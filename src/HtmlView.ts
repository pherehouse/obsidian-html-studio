import { App, Menu, Modifier, WorkspaceLeaf, FileView, FileSystemAdapter, TFile, TAbstractFile, setIcon, Notice, ViewStateResult, getLanguage } from "obsidian";
import { HtmlPluginSettings, isMacPlatform, isIosPlatform } from './HtmlPluginSettings';
import { HtmlPluginOpMode } from './HtmlPluginOpMode';
import { handleInternalAnchorClick } from './anchorNavigation';
import { observeFrameNavigation } from './frameNavigation';
import { previewModeMessage } from './previewModeMessage';

import { extract } from "single-filez-core/processors/compression/compression-extract.js";
import * as zip from  '@zip.js/zip.js';
import { convert } from "mhtml-to-html";
import DOMPurify from 'dompurify';
import Mark from 'mark.js';
import type { Hotkey as NativeHotkey } from 'obsidian';
import { shell } from 'electron';

interface FrameView extends HTMLIFrameElement { mainView: MainView; csp: string; }
interface MainView extends HTMLElement {
 app: App; settings: HtmlPluginSettings; iframe: FrameView; searchBar: HTMLElement; file: TFile;
 __ohpBlockLinks: boolean; formStateEligible: boolean; pendingScrollY: number;
 onSelfWrite?: (text: string) => void; flushFormState?: () => Promise<void>; cancelFormState?: () => void;
 openSearch: () => void; ZoomIn: () => void; ZoomOut: () => void; ResetZoom: () => void;
}
interface FormEntry { c?: boolean; v?: string; m?: string[]; }
type FormState = Record<string, FormEntry>;
type FormElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
interface HotkeyApp extends App { hotkeyManager?: { getHotkeys?(id: string): NativeHotkey[]; getDefaultHotkeys?(id: string): NativeHotkey[]; }; }

import NP from 'number-precision';

// Obsidian exposes its own i18next instance as a global; fall back to English
// text when it is not available (e.g. future app versions).
declare const i18next: { t: (key: string) => string } | undefined;
function ohpT( key: string, fallback: string ): string {
	try {
		if( typeof i18next !== 'undefined' && i18next && typeof i18next.t === 'function' ) {
			const translated = i18next.t( key );
			if( translated && translated !== key )
				return translated;
		}
	} catch { /* Optional feature unavailable; keep the fallback. */ }
	return fallback;
}

export const HTML_FILE_EXTENSIONS = ["html", "htm"];
export const VIEW_TYPE_HTML = "html-view";
export const ICON_HTML = "doc-html";
export const MHTML_FILE_EXTENSIONS = ["mht", "mhtml"];


export class HtmlView extends FileView {
	mainView!: MainView;
	private watcher: ExternalChangeWatcher | null = null;
	private watcherRegistered: boolean = false;
	private pendingScrollY: number = 0;
	private navigationHash: string = '';
	private pendingNavigationHash: string | null = null;
	private navigationReady: boolean = false;
	private disposeNavigation: (() => void) | null = null;
	private navigationUpdate: Promise<void> = Promise.resolve();
	private recordingNavigation: boolean = false;

	// fork: current file reference + visual-editing state
	private currentFile: TFile | null = null;
	private __ohpEdEditing: boolean = false;
	private __ohpEdDirty: boolean = false;
	private __ohpEdSlides: HTMLElement[] | null = null;
	private __ohpEdIdx: number = 0;
	private __ohpEdKeyHandler: ((evt: KeyboardEvent) => void) | null = null;
	private __ohpEdPrevBtn: HTMLButtonElement | null = null;
	private __ohpEdNextBtn: HTMLButtonElement | null = null;

	constructor(leaf: WorkspaceLeaf, private settings: HtmlPluginSettings) {
		super(leaf);
	}

	getState(): Record<string, unknown> {
		// Keep the last committed hash until setViewState captures the old state.
		return { ...super.getState(), htmlStudioHash: this.navigationHash };
	}

	async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
		const previousHash = this.navigationHash;
		const previousFile = this.file;
		await super.setState(state, result);
		const hash = typeof state.htmlStudioHash === 'string' ? state.htmlStudioHash : null;
		if( hash === null && previousFile !== this.file )
			return; // Freshly opened pages choose their own initial route.
		const nextHash = hash ?? '';
		if( previousHash !== nextHash )
			result.history = true;
		this.navigationHash = nextHash;
		if( this.recordingNavigation ) return;
		this.pendingNavigationHash = nextHash;
		this.applyNavigationState();
	}

	private applyNavigationState(): void {
		if( !this.navigationReady || this.pendingNavigationHash === null )
			return;
		const win = this.mainView?.iframe?.contentWindow;
		if( !win ) return;
		const hash = this.pendingNavigationHash;
		this.pendingNavigationHash = null;
		if( win.location.hash !== hash )
			win.location.hash = hash;
	}

	private setupNavigationHistory(iframe: HTMLIFrameElement): void {
		this.navigationReady = true;
		if( this.pendingNavigationHash === null )
			this.navigationHash = iframe.contentWindow.location.hash;
		this.applyNavigationState();
		this.disposeNavigation?.();
		this.disposeNavigation = observeFrameNavigation(iframe.contentWindow, (hash, replace) => {
			this.navigationUpdate = this.navigationUpdate.then(async () => {
				if( !this.navigationReady || this.mainView?.iframe !== iframe || !this.file ) return;
				if( replace ) { this.navigationHash = hash; return; }
				if( hash === this.navigationHash ) return;
				// Record through FileView so native arrows and navigation commands
				// share the same history, without rebuilding the HTML document.
				this.recordingNavigation = true;
				try {
					await this.leaf.setViewState({
						...this.leaf.getViewState(),
						state: { ...this.getState(), htmlStudioHash: hash },
					});
				} finally { this.recordingNavigation = false; }
			}).catch(showError);
		});
	}

	async onLoadFile(file: TFile): Promise<void> {
		this.disposeNavigation?.();
		this.disposeNavigation = null;
		this.navigationReady = false;
		this.navigationHash = '';
		this.pendingNavigationHash = null;
		// fork: reset file reference + editing state on each load
		this.currentFile = file;
		this.__ohpEdEditing = false;
		this.__ohpEdDirty = false;
		this.__ohpEdSlides = null;
		this.__ohpEdKeyHandler = null;

		this.contentEl.empty();
	
		try {
			// whole HTML file ArrayBuffer
			const contents = await this.app.vault.readBinary(file);
			
			// Obsidian's HTMLElement and Node API: https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts
			
			let htmlStr = null;
			let isPlainHtml = false; // plain text .html/.htm file, eligible for form state persistence

			if( this.settings.mhtmlSupport && (MHTML_FILE_EXTENSIONS.indexOf(file.extension) >= 0) ) {
				// Support MHTML, Feature request #19
				const { data } = await convert(new Uint8Array(contents));
				htmlStr = data;
			} else {
				try {
					// the HTML file made by SingleFileZ
				(window as Window & { zip?: typeof zip }).zip = zip;
					const { docContent } = await extract(new Blob([new Uint8Array(contents)]), { noBlobURL: true });

					htmlStr = docContent;
				} catch {
					// the HTML file not made by SingleFileZ
					const decoder = new TextDecoder();
					htmlStr = decoder.decode(contents); // decode with UTF8
					isPlainHtml = true;
				}
			}
			
			// https://github.com/nefe/number-precision
			NP.enableBoundaryChecking(false); // default param is true
			
			let parser = new DOMParser();
			this.mainView = this.contentEl.createDiv() as unknown as MainView;
			this.mainView.addClass( 'html-studio-main-view' );
			this.mainView.createDiv({
				cls: 'html-studio-mode-hint',
				text: previewModeMessage(this.settings.opMode, typeof getLanguage === 'function' ? getLanguage() : 'en'),
				attr: { role: 'note' },
			});
			//this.mainView.insertAdjacentHTML( 'beforeend', MAINVIEW_HTML ); // direct assign safe HTML code
			let mainViewEl = parser.parseFromString( MAINVIEW_HTML, 'text/html' );
			this.mainView.appendChild( mainViewEl.body.childNodes[0] ); // append document-search-container
			this.mainView.appendChild( mainViewEl.body.childNodes[1] ); // append iframe
			const searchBar = this.mainView.querySelector<HTMLElement>( "#ohpMainView" );
			const iframe = this.mainView.querySelector<FrameView>( "#ohpIframe" );
			const baseHref = getHtmlBaseHref( this.app, file );
			
			let dom = null, applyAnchorFix = true;
			switch( this.settings.opMode ) {
				case HtmlPluginOpMode.Balance:
					dom = parser.parseFromString( htmlStr, 'text/html' );
					ensureBaseHref( dom, baseHref );
					await removeScriptTagsAndExtScripts( dom );
					await sanitizeAndApplyPatches( dom );
					await restoreStateBySettings( dom, this.settings );
					//iframe.sandbox = "allow-forms allow-modals allow-pointer-lock allow-popups allow-presentation allow-top-navigation-by-user-activation";
					iframe.csp = "script-src 'none'; require-trusted-types-for 'script'; object-src 'none'; frame-src https: http: mediastream: blob:;";
					iframe.srcdoc = dom.documentElement.outerHTML;
					break;
				
				case HtmlPluginOpMode.LowRestricted:
					dom = parser.parseFromString( htmlStr, 'text/html' );
					ensureBaseHref( dom, baseHref );
					await removeScriptTagsAndExtScripts( dom );
					await restoreStateBySettings( dom, this.settings );
					iframe.srcdoc = dom.documentElement.outerHTML;
					break;
				
				case HtmlPluginOpMode.Unrestricted:
					iframe.srcdoc = injectBaseHrefToHtml( htmlStr, baseHref );
					break;
				
				case HtmlPluginOpMode.HighRestricted: {
					DOMPurify.addHook( 'afterSanitizeAttributes' , ohpAfterSanitizeAttributes ); // disable some elements to avoid XSS attacks
					const cleanHtmlHR = DOMPurify.sanitize( injectBaseHrefToHtml(htmlStr, baseHref), hrModeConfig );
					DOMPurify.removeHook( 'afterSanitizeAttributes' ); // keep the singleton clean for other modes
					// iframe.sandbox = "allow-forms allow-modals allow-pointer-lock allow-popups allow-presentation allow-top-navigation-by-user-activation";
					iframe.csp = "default-src 'none'; script-src 'none'; object-src 'none'; frame-src https: http: mediastream: blob:; font-src 'self' data:; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self' data:; "; 
					iframe.srcdoc = cleanHtmlHR;
					break;
									
				}
				case HtmlPluginOpMode.Text: {
					const cleanHtmlText = DOMPurify.sanitize( injectBaseHrefToHtml(htmlStr, baseHref), textModeConfig );
					iframe.setAttribute( 'sandbox', 'allow-same-origin' );
					iframe.csp = "default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; font-src 'self' data:; img-src 'none'; style-src 'unsafe-inline'; media-src 'none'; ";
					iframe.srcdoc = cleanHtmlText;
					applyAnchorFix = false;
					break;
				}
			}
				
			iframe.mainView = this.mainView;
		this.mainView.app = this.app;
		this.mainView.settings = this.settings;
		this.mainView.__ohpBlockLinks = this.settings.blockLinkClick; // fork: initial link-interception state
		this.mainView.searchBar = searchBar;
			this.mainView.iframe = iframe;
			this.mainView.file = file;
			this.mainView.formStateEligible = isPlainHtml && this.settings.saveFormState
				&& this.settings.opMode !== HtmlPluginOpMode.HighRestricted
				&& this.settings.opMode !== HtmlPluginOpMode.Text;
			// let the file watcher know which content we wrote ourselves, so that
			// form state saves do not look like an external modification
			this.mainView.onSelfWrite = (text: string) => this.watcher?.noteSelfWrite( text );
			// restore the scroll position when this load is a reload after a file change
			this.mainView.pendingScrollY = this.pendingScrollY;
			this.pendingScrollY = 0;
			this.setupExternalChangeWatcher( file, isPlainHtml );
			iframe.onload = async () => {
				this.setupNavigationHistory(iframe);
				if( applyAnchorFix ) {
					// fix some behaviors for consistency with Shadow DOM and Obsidian
					applyUserInteractivePatches( iframe.contentDocument );
					await modifyAnchorTarget( iframe.contentDocument, iframe.mainView.app );
					iframe.contentWindow.addEventListener( 'click', handleInternalAnchorClick );
				}

				await restoreStateBySettings( iframe.contentWindow.document, iframe.mainView.settings );
				await buildUserInteractiveFacilities( iframe.mainView );

				if( iframe.mainView.formStateEligible )
					await setupFormStatePersistence( iframe.mainView );

				if( iframe.mainView.pendingScrollY > 0 )
					iframe.contentWindow.scrollTo( 0, iframe.mainView.pendingScrollY );

				// bubble iframe's 'keydown' event to parent (issue #16)
			iframe.contentWindow.addEventListener( 'keydown', (evt) => {
				iframe.dispatchEvent( new KeyboardEvent(evt.type, evt) );
			}, false );

			// fork: intercept external-link clicks (capture phase, runs before page's own
			// tracking/navigation scripts). Cmd/Ctrl+click always opens the link.
			iframe.contentWindow.addEventListener( 'click', (evt) => {
				if( !iframe.mainView.__ohpBlockLinks )
					return;
				if( evt.metaKey || evt.ctrlKey )
					return;
				if( evt.defaultPrevented )
					return;
				const aElm = (evt.composedPath() as HTMLElement[]).find( (elm) => elm.nodeName === "A" ) as HTMLAnchorElement | undefined;
				if( !aElm || !aElm.getAttribute || !aElm.getAttribute("href") )
					return;
				const href = aElm.getAttribute("href");
				if( /^\s*(#|javascript:)/i.test(href) )
					return;
				evt.preventDefault();
				evt.stopPropagation();
				let shown = aElm.href || href;
				if( shown.length > 80 )
					shown = shown.slice(0, 80) + "…";
				new Notice("已拦截链接点击：" + shown + "\n手动打开：⌘/Ctrl + 点击", 4000);
			}, true );

				// Workaround: install a fake instanceOf() for Obsidian's app.js to avoid TypeError exception  (issue #33)
				iframe.contentWindow.document.body.instanceOf = function<T>(this: HTMLElement, _typeObject: new () => T): this is HTMLElement & T { return false; };
			};
			
			dispatchEvent(new CustomEvent("DOMContentLoaded"));
		
		} catch (error) {
			await showError(error);
		}
	}

	onunload(): void {
		this.disposeNavigation?.();
		this.disposeNavigation = null;
		this.navigationReady = false;
		this.watcher?.dispose();
		this.watcher = null;
	}

	async onUnloadFile(file: TFile): Promise<void> {
		this.disposeNavigation?.();
		this.disposeNavigation = null;
		this.navigationReady = false;
		this.watcher?.dispose();
		this.watcher = null;

		// write out pending form state before the file view goes away
		const mv = this.mainView;
		if( mv && mv.flushFormState ) {
			try {
				await mv.flushFormState();
			} catch { /* Optional feature unavailable; keep the fallback. */ }
		}
		return super.onUnloadFile(file);
	}

	// watch the opened file and reload the view when it is modified outside of it
	private setupExternalChangeWatcher( file: TFile, isPlainHtml: boolean ): void {
		this.watcher?.dispose();
		this.watcher = createExternalChangeWatcher( {
			// only plain HTML files can be self-written by the form state feature,
			// so only those need the self-write comparison
			readFile: isPlainHtml ? () => this.app.vault.read(file) : null,
			onReload: () => this.reloadFile(),
		} );

		if( this.watcherRegistered )
			return;

		// registered once per view; Obsidian detaches it when the view is unloaded
		this.watcherRegistered = true;
		this.registerEvent( this.app.vault.on( 'modify', (modified: TAbstractFile) => {
			if( !this.settings.autoReloadOnChange || !this.file )
				return;
			if( !(modified instanceof TFile) || modified.path !== this.file.path )
				return;

			this.watcher?.handleModify();
		} ) );
	}

	private async reloadFile(): Promise<void> {
		const file = this.file;
		if( !file )
			return;

		const mv = this.mainView;
		// the file on disk is newer than our in-memory form state, so drop the
		// pending write instead of flushing it over the external change
		if( mv && mv.cancelFormState )
			mv.cancelFormState();

		try {
			this.pendingScrollY = mv?.iframe?.contentWindow?.scrollY || 0;
		} catch {
			this.pendingScrollY = 0;
		}

		await this.onLoadFile( file );
	}

	// F5 / "Reload file" - reload on demand
	reloadFileOnDemand(): void {
		void this.reloadFile();
	}
	
	onPaneMenu(menu: Menu, source: string): void {
		if( source !== 'more-options' ) // only handle 'more-options' onMoreOptionsMenu()
			return;

		menu.addItem((item) => {
			item
				.setTitle( i18next.t("interface.menu.find") )
				.setIcon( "lucide-search" )
				.onClick(async () => {
					this.mainView.openSearch();
				} );
		});
		menu.addItem((item) => {
			item
				.setTitle( ohpT("commands.zoom-in", "Zoom in") )
				.setIcon( "plus-with-circle" )
				.onClick( async () => {
					 this.mainView.ZoomIn();
				} );
		});
		menu.addItem((item) => {
			item
				.setTitle( i18next.t("commands.zoom-out") )
				.setIcon( "minus-with-circle" )
				.onClick( async () => {
					 this.mainView.ZoomOut();
				} );
		});
		menu.addItem((item) => {
			item
				.setTitle( i18next.t("commands.reset-zoom") )
				.setIcon( "reset" )
				.onClick( async () => {
					 this.mainView.ResetZoom();
				} );
		});

		// fork: visual editing + save + open-in-browser + link-interception toggle
		menu.addItem((item) => {
			item
				.setTitle( this.__ohpEdEditing ? "退出编辑" : "编辑此页面" )
				.setIcon( "pencil" )
				.onClick( async () => {
					await this.toggleEditMode();
				} );
		});
		menu.addItem((item) => {
			item
				.setTitle( "保存修改" )
				.setIcon( "save" )
				.onClick( async () => {
					await this.saveEdits();
				} );
		});
		menu.addItem((item) => {
			item
				.setTitle( "在默认浏览器中打开" )
				.setIcon( "globe" )
				.onClick( async () => {
					await this.ohpOpenInBrowser();
				} );
		});
		menu.addItem((item) => {
			const on = this.mainView && (this.mainView).__ohpBlockLinks;
			item
				.setTitle( "拦截链接点击：" + (on ? "开" : "关") )
				.setIcon( on ? "shield" : "shield-off" )
				.onClick( () => {
					(this.mainView).__ohpBlockLinks = !(this.mainView).__ohpBlockLinks;
					new Notice( (this.mainView).__ohpBlockLinks
						? "已开启链接拦截：点击外链不跳转，⌘/Ctrl + 点击手动打开"
						: "已关闭链接拦截：点击外链直接跳转" );
				} );
		});

		menu.addSeparator();
		super.onPaneMenu(menu, source);
	}

	// ==================== fork: visual editing ====================

	private ohpEdGetIframe(): HTMLIFrameElement | null {
		return this.mainView ? this.mainView.querySelector<FrameView>( "#ohpIframe" ) : null;
	}

	private async ohpOpenInBrowser(): Promise<void> {
		if( !this.currentFile ) {
			new Notice( "没有可打开的文件" );
			return;
		}
		try {
			const adapter = this.app.vault.adapter;
			if (!(adapter instanceof FileSystemAdapter)) throw new Error("Local filesystem required");
			const absPath = adapter.getFullPath( this.currentFile.path );

			await shell.openPath( absPath );
			new Notice( "已在默认浏览器中打开" );
		} catch (error) {
			new Notice( "打开失败：" + String(error) );
		}
	}

	private ohpEdDetectSlides( root: HTMLElement ): { list: HTMLElement[]; sel: string } | null {
		const SELS = [".deck .slide", ".deck > .slide", ".reveal .slides > section", "section.slide", ".slides > section", "main > section", "body > section"];
		const EX = /number|dot|nav|toc|progress|overview|thumb|counter|pagination|pager|bullet|indicator|scrubber|footer|header|badge|bar\b|btn|button/i;
		for( const sel of SELS ) {
			const list = Array.from( root.querySelectorAll( sel ) ).filter(
				(el) => !EX.test( el.getAttribute("class") || "" )
			) as HTMLElement[];
			if( list.length >= 1 )
				return { list, sel };
		}
		return null;
	}

	// only treat as a real paged deck when slides are hidden-by-default or absolutely stacked
	private ohpEdIsPaged( list: HTMLElement[] ): boolean {
		if( !list || !list.length )
			return false;
		let hidden = 0, abs = 0;
		for( const el of list ) {
			const cs = (el.ownerDocument.defaultView as Window).getComputedStyle( el );
			if( cs.display === "none" )
				hidden++;
			else if( cs.position === "absolute" || cs.position === "fixed" )
				abs++;
		}
		return hidden === list.length || abs === list.length;
	}

	private async toggleEditMode(): Promise<void> {
		const iframe = this.ohpEdGetIframe();
		if( !iframe || !iframe.contentDocument || !iframe.contentDocument.body ) {
			new Notice( "页面尚未加载完成" );
			return;
		}
		const doc = iframe.contentDocument;

		// ----- exit edit mode -----
		if( this.__ohpEdEditing ) {
			doc.getElementById( "__ohpEdStyle" )?.remove();
			doc.getElementById( "__ohpEdBar" )?.remove();
			doc.querySelectorAll( ".__ohpCur" ).forEach( (el) => el.classList.remove( "__ohpCur" ) );
			if( this.__ohpEdKeyHandler ) {
				iframe.contentWindow.removeEventListener( "keydown", this.__ohpEdKeyHandler, true );
				this.__ohpEdKeyHandler = null;
			}
			doc.querySelectorAll( "[contenteditable]" ).forEach( (el) => {
				el.removeAttribute( "contenteditable" );
				el.removeAttribute( "spellcheck" );
			} );
			doc.querySelectorAll( "[data-ohp-ed]" ).forEach( (el) => el.removeAttribute( "data-ohp-ed" ) );
			doc.querySelectorAll( "[data-ohp-toc-idx]" ).forEach( (el) => el.removeAttribute( "data-ohp-toc-idx" ) );
			this.__ohpEdEditing = false;
			new Notice( this.__ohpEdDirty ? "已退出编辑。未保存的修改仍留在预览中，可重新开启编辑后保存。" : "已退出编辑" );
			return;
		}

		// ----- enter edit mode -----
		const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style") as HTMLStyleElement;
		style.id = "__ohpEdStyle";
		const EDIT_CSS = '[contenteditable]{outline:none}[contenteditable]:hover{box-shadow:0 0 0 2px rgba(59,108,255,.3);border-radius:4px;cursor:text}[contenteditable]:focus{box-shadow:0 0 0 2px rgba(59,108,255,.85);border-radius:4px}img[data-ohp-ed]{cursor:pointer}img[data-ohp-ed]:hover{outline:2px dashed rgba(59,108,255,.75);outline-offset:3px}html,body{height:auto !important;overflow:auto !important}';
		const det = this.ohpEdDetectSlides( doc.body );
		this.__ohpEdSlides = det && det.list.length > 1 && this.ohpEdIsPaged( det.list ) ? det.list : [];
		let navCSS = "";
		if( this.__ohpEdSlides.length > 1 && det ) {
			if( det.sel.indexOf( ".deck" ) === 0 )
				navCSS += ".deck{height:auto !important;min-height:100vh !important;overflow:visible !important}";
			navCSS += det.sel + "{display:none !important}";
			navCSS += det.sel + ".__ohpCur{display:block !important;position:relative !important;inset:auto !important;width:100% !important;min-height:100vh !important;opacity:1 !important;visibility:visible !important;transform:none !important;pointer-events:auto !important}";
			navCSS += "#__ohpEdBar{position:fixed;bottom:18px;left:50%;margin-left:-170px;width:340px;display:flex;align-items:center;justify-content:center;gap:16px;z-index:2147483000;background:rgba(20,24,33,.92);border:1px solid rgba(255,255,255,.14);border-radius:24px;padding:8px 18px;box-shadow:0 8px 30px rgba(0,0,0,.4);font-family:-apple-system,'PingFang SC',sans-serif}";
			navCSS += "#__ohpEdBar button{cursor:pointer;border:none;background:rgba(59,108,255,.9);color:#fff;width:32px;height:32px;border-radius:50%;font-size:15px;line-height:1;padding:0}";
			navCSS += "#__ohpEdBar button:disabled{background:rgba(255,255,255,.15);cursor:default}";
			navCSS += "#__ohpEdIndicator{color:#e8ecf3;font-size:14px;min-width:64px;text-align:center;letter-spacing:.5px;user-select:none}";
		}
		style.textContent = EDIT_CSS + navCSS;
		doc.body.appendChild( style );

		if( this.__ohpEdSlides.length > 1 ) {
			const bar = doc.adoptNode(createDiv());
			bar.id = "__ohpEdBar";
			const prev = doc.adoptNode(createEl('button'));
			prev.textContent = "◀";
			const ind = doc.adoptNode(createSpan());
			ind.id = "__ohpEdIndicator";
			const next = doc.adoptNode(createEl('button'));
			next.textContent = "▶";
			bar.appendChild( prev );
			bar.appendChild( ind );
			bar.appendChild( next );
			doc.body.appendChild( bar );
			this.__ohpEdPrevBtn = prev;
			this.__ohpEdNextBtn = next;
			prev.addEventListener( "click", (e) => { e.stopPropagation(); this.ohpEdShow( this.__ohpEdIdx - 1 ); } );
			next.addEventListener( "click", (e) => { e.stopPropagation(); this.ohpEdShow( this.__ohpEdIdx + 1 ); } );
			const kh = (evt: KeyboardEvent) => {
				if( evt.metaKey || evt.ctrlKey || evt.altKey )
					return;
				const t = evt.target as HTMLElement | null;
				if( t && (t.isContentEditable || (t.closest && t.closest( "input,textarea,select" ))) )
					return;
				if( evt.key === "ArrowRight" || evt.key === "PageDown" ) {
					evt.preventDefault();
					evt.stopPropagation();
					this.ohpEdShow( this.__ohpEdIdx + 1 );
				} else if( evt.key === "ArrowLeft" || evt.key === "PageUp" ) {
					evt.preventDefault();
					evt.stopPropagation();
					this.ohpEdShow( this.__ohpEdIdx - 1 );
				}
			};
			this.__ohpEdKeyHandler = kh;
			iframe.contentWindow.addEventListener( "keydown", kh, true );
			const startIdx = this.__ohpEdSlides.findIndex( (s) => s.classList.contains("is-active") || s.classList.contains("present") || s.classList.contains("current") || s.classList.contains("active") );
			this.ohpEdShow( startIdx >= 0 ? startIdx : 0 );
		}

		// mark every text-bearing wrapper editable via TreeWalker
		const SKIP_TAG = new Set( ["SCRIPT","STYLE","NOSCRIPT","TEMPLATE","IMG","BR","HR","IFRAME","CANVAS","VIDEO","AUDIO","INPUT","TEXTAREA","SELECT","OPTION","SVG","PATH","CIRCLE","RECT","ELLIPSE","LINE","POLYGON","POLYLINE","G","TEXT","TSPAN"] );
		const walker = doc.createTreeWalker( doc.body, NodeFilter.SHOW_TEXT );
		while( walker.nextNode() ) {
			const node = walker.currentNode as Text;
			if( !node.nodeValue || !node.nodeValue.trim() )
				continue;
			const el = node.parentElement;
			if( !el || el === doc.body || el === doc.documentElement )
				continue;
			if( SKIP_TAG.has( el.tagName.toUpperCase() ) )
				continue;
			if( el.closest( "#__ohpEdBar" ) )
				continue;
			if( el.closest( ".toc" ) )
				continue;
			if( el.closest( "[contenteditable]" ) )
				continue;
			el.setAttribute( "contenteditable", "true" );
			el.setAttribute( "spellcheck", "false" );
			el.addEventListener( "input", () => { this.__ohpEdDirty = true; } );
		}

		// images: click to replace
		doc.querySelectorAll( "img" ).forEach( (img) => {
			img.setAttribute( "data-ohp-ed", "1" );
			img.addEventListener( "click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.ohpEdReplaceImage( img );
			} );
		} );

		// floating TOC (.toc .toc-item): generated by JS from slide data-title.
		// make button text editable (saved back to data-title); intercept click during edit.
		doc.querySelectorAll( ".toc .toc-item" ).forEach( (btn) => {
			const idx = parseInt( btn.getAttribute( "data-toc-idx" ) || "", 10 );
			if( !(idx >= 0) )
				return;
			btn.setAttribute( "contenteditable", "true" );
			btn.setAttribute( "spellcheck", "false" );
			btn.setAttribute( "data-ohp-toc-idx", String(idx) );
			btn.addEventListener( "input", () => { this.__ohpEdDirty = true; } );
			btn.addEventListener( "click", (e) => {
				if( this.__ohpEdEditing ) {
					e.preventDefault();
					e.stopPropagation();
				}
			}, true );
		} );

		this.__ohpEdEditing = true;
		new Notice( "编辑模式已开启：← → 切换页面，点击文字修改，点击图片替换；完成后在菜单中选择「保存修改」" );
	}

	private ohpEdShow( idx: number ): void {
		const slides = this.__ohpEdSlides || [];
		if( !slides.length )
			return;
		this.__ohpEdIdx = Math.max( 0, Math.min( idx, slides.length - 1 ) );
		slides.forEach( (s, j) => s.classList.toggle( "__ohpCur", j === this.__ohpEdIdx ) );
		const iframe = this.ohpEdGetIframe();
		const idoc = iframe && iframe.contentDocument;
		if( idoc ) {
			const ind = idoc.getElementById( "__ohpEdIndicator" );
			if( ind )
				ind.textContent = (this.__ohpEdIdx + 1) + " / " + slides.length;
			if( this.__ohpEdPrevBtn )
				this.__ohpEdPrevBtn.disabled = this.__ohpEdIdx <= 0;
			if( this.__ohpEdNextBtn )
				this.__ohpEdNextBtn.disabled = this.__ohpEdIdx >= slides.length - 1;
			idoc.documentElement.scrollTop = 0;
		}
	}

	private ohpEdReplaceImage( img: HTMLImageElement ): void {
		const input = createEl( "input", { type: "file", cls: "html-studio-hidden-input" } );
		input.accept = "image/*";
		activeDocument.body.appendChild( input );
		input.addEventListener( "change", () => {
			const f = input.files && input.files[0];
			if( f ) {
				const r = new FileReader();
				r.onload = () => {
					img.src = r.result as string;
					this.__ohpEdDirty = true;
					new Notice( "图片已替换（保存后以 data URL 内嵌）" );
				};
				r.readAsDataURL( f );
			}
			input.remove();
		} );
		input.click();
	}

	private ohpEdClean( node: HTMLElement ): void {
		node.querySelector( "#__ohpEdStyle" )?.remove();
		node.classList.remove( "__ohpCur" );
		node.querySelectorAll( ".__ohpCur" ).forEach( (el) => el.classList.remove( "__ohpCur" ) );
		node.querySelectorAll( "[contenteditable]" ).forEach( (el) => {
			el.removeAttribute( "contenteditable" );
			el.removeAttribute( "spellcheck" );
		} );
		node.querySelectorAll( "[data-ohp-ed]" ).forEach( (el) => el.removeAttribute( "data-ohp-ed" ) );
		// strip runtime-generated UI (floating TOC, dot-nav, etc.) so it never gets saved back
		node.querySelectorAll( ".toc, .dot-nav, .progress-bar, .notes-overlay, .overview" ).forEach( (el) => el.remove() );
	}

	private async saveEdits(): Promise<void> {
		const iframe = this.ohpEdGetIframe();
		if( !iframe || !iframe.contentDocument || !this.currentFile ) {
			new Notice( "没有可保存的文件" );
			return;
		}
		if( !this.__ohpEdEditing && !this.__ohpEdDirty ) {
			new Notice( "没有需要保存的修改" );
			return;
		}
		const doc = iframe.contentDocument;
		try {
			const origHtml = await this.app.vault.read( this.currentFile );
			const master = new DOMParser().parseFromString( origHtml, "text/html" );
			const iDet = this.ohpEdDetectSlides( doc.body );
			const mDet = this.ohpEdDetectSlides( master.body );

			if( iDet && mDet && iDet.list.length === mDet.list.length ) {
				// collect edited TOC texts (strip number span) to write back into slide data-title
				const tocTexts: Record<number, string> = {};
				doc.querySelectorAll( "[data-ohp-toc-idx]" ).forEach( (btn) => {
					const idx = parseInt( btn.getAttribute( "data-ohp-toc-idx" ), 10 );
					if( !(idx >= 0) )
						return;
					const c = btn.cloneNode( true ) as HTMLElement;
					c.querySelectorAll( ".toc-number" ).forEach( (n) => n.remove() );
					const txt = (c.textContent || "").trim();
					if( txt )
						tocTexts[idx] = txt;
				} );
				iDet.list.forEach( (iSlide, i) => {
					const c = iSlide.cloneNode( true ) as HTMLElement;
					this.ohpEdClean( c );
					if( tocTexts[i] != null )
						c.setAttribute( "data-title", tocTexts[i] );
					mDet.list[i].replaceWith( c );
				} );
			} else {
				if( this.settings.opMode !== HtmlPluginOpMode.Unrestricted ) {
					new Notice( "该页面无幻灯片结构，当前渲染模式会剥离脚本，为避免破坏原文件请在 unrestricted 模式下保存" );
					return;
				}
				const cBody = doc.body.cloneNode( true ) as HTMLElement;
				this.ohpEdClean( cBody );
				// store requirement: no direct innerHTML assignment (unsafe) —
				// import the edited nodes into the master document instead
				const importedNodes = Array.from( cBody.childNodes ).map( (n) => master.importNode( n, true ) );
				master.body.replaceChildren( ...importedNodes );
			}

			const html = "<!DOCTYPE html>\n" + master.documentElement.outerHTML;
			await this.app.vault.modify( this.currentFile, html );
			this.__ohpEdDirty = false;
			new Notice( "已保存：" + this.currentFile.path );
		} catch (error) {
			await showError( error );
		}
	}

	canAcceptExtension(extension: string) {
		return HTML_FILE_EXTENSIONS.includes(extension);
	}

	getViewType() {
		return VIEW_TYPE_HTML;
	}

	getIcon() {
		// built-in icons list: https://forum.obsidian.md/t/list-of-available-icons-for-component-seticon/16332
		return "code-glyph";  // </>
	}
}

function getHtmlBaseHref(app: App, file: TFile): string {
	try {
		const resourcePath = app?.vault?.getResourcePath(file);
		return resourcePath || "";
	} catch {
		return "";
	}
}

function ensureBaseHref(doc: Document, baseHref: string): void {
	if( !doc?.head || !baseHref ) return;
	let baseElm = doc.querySelector("base");
	if( !baseElm ) {
		baseElm = doc.adoptNode(createEl('base'));
		doc.head.prepend(baseElm);
	}
	baseElm.setAttribute("href", baseHref);
}

function injectBaseHrefToHtml(htmlStr: string, baseHref: string): string {
	if( !htmlStr || !baseHref ) return htmlStr;
	try {
		const doc = (new DOMParser()).parseFromString( htmlStr, "text/html" );
		ensureBaseHref( doc, baseHref );
		return doc.documentElement.outerHTML;
	} catch {
		return htmlStr;
	}
}

export async function showError(e: unknown): Promise<void> {
	const notice = new Notice("", 8000);
	notice.messageEl.createEl('strong', { text: 'HTML studio error' });
	notice.messageEl.createDiv({ text: e instanceof Error ? e.message : (typeof e === "string" ? e : "Unknown error") });
}

// store requirement: no direct style assignments (obsidianmd/no-static-styles-assignment).
// Styles for the rendered document (both the pre-parse document and the live
// iframe document) are applied through a dedicated <style> element instead.
function setDocPatchStyle( doc: Document, id: string, css: string ): void {
	let styleEl = doc.getElementById( id );
	if( !styleEl ) {
		styleEl = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
		styleEl.id = id;
		( doc.head || doc.documentElement ).appendChild( styleEl );
	}
	styleEl.textContent = css;
}

const ZOOM_STYLE_ID = '__ohpZoomStyle';

function setZoomStyle( doc: Document, zoomValue: number ): void {
	// fork fix: only apply transform when zooming — any transform value (even scale(1))
	// creates a new containing block and breaks position:fixed descendants.
	setDocPatchStyle( doc, ZOOM_STYLE_ID,
		zoomValue && zoomValue !== 1
			? `html{transform-origin:left top;transform:scale(${zoomValue});}`
			: '' );
}

// for High Restricted Mode HtmlPluginOpMode.HighRestricted DOMPurify
function ohpAfterSanitizeAttributes( node: Element ) {
	if( !node.nodeName )
		return;
		
	switch(node.nodeName) {
		case 'INPUT':
		case 'BUTTON':
		case 'TEXTAREA':
		case 'SELECT':
		case 'OPTION':
			node.setAttribute('readOnly', 'true');
			node.setAttribute('disabled', 'disabled');
			break;
			
		case 'IFRAME':
			// force apply all restrictions
			node.setAttribute('sandbox', '');
			break;
	}
}

// for Balance Mode HtmlPluginOpMode.Balance
async function sanitizeAndApplyPatches( doc: Document ): Promise<void> {
	for( const elm of doc.querySelectorAll("*") ) {
		let illSet = new Set<string>();
		for( const attr of elm.attributes ) {
			let name = attr.name;
			if( name.indexOf('-') > 0 )
				name = `${name.split('-')[0]}-*`;
				
			if( !BM_ALLOWED_ATTRS.contains(name) && !illSet.has(attr.name) )
				illSet.add( attr.name );
		}
		
		for( const attrName of illSet ) {
			elm.removeAttribute( attrName );
		}
		
		if( elm.instanceOf(HTMLAnchorElement) ) {
			// ESLint
			/*			
			if( elm.target === '_blank') {
				if( !elm.rel.contains('noopener') )
					elm.rel += ' noopener';
				if( !elm.rel.contains('noreferrer') )
					elm.rel += ' noreferrer';
			}
			*/
			
			// avoid XSS attack
		if( elm.href && elm.protocol.contains("javascript:") ) {
			elm.setAttribute( 'href', 'javascript:void(0)' );
			elm.classList.add( 'ohp-disabled-link' ); // cursor style comes from the patch <style> below
		}
		} else if( elm.instanceOf(HTMLInputElement) ) {
			// This is ignored if the value of the type attribute is hidden, range, color, checkbox, radio, file, or a button type.
			elm.readOnly = true;
		} else if( elm.instanceOf(HTMLTextAreaElement) ) {
			elm.setAttribute( 'disabled', 'disabled' );
		} else if( elm.instanceOf(HTMLIFrameElement) ) {
			if( elm.src && elm.src !== "about:blank" ) {
				// avoid XSS attack
				try {
					let url = new URL( elm.src );
					if( url.protocol.contains("javascript:") )
						elm.removeAttribute( 'src' );
				} catch {
					elm.removeAttribute( 'src' );
				}
			}
			
			// force apply all restrictions
			elm.setAttribute( 'sandbox', '' );
		}
	}
}

function applyUserInteractivePatches( doc: Document ) {
	// store requirement: styles are applied via an injected <style> element
	// instead of direct assignments (obsidianmd/no-static-styles-assignment)
	let css = '';

	// avoid some HTML files unable to scroll, only when 'overflow' is not set
	if( doc.body.style.overflow === '' )
		css += 'body{overflow-x:hidden;overflow-y:auto;}';
	// avoid horizontal overflow on any element
	if( doc.body.style.maxWidth === '' )
		css += 'body{max-width:100%;}';
	// avoid some HTML files unable to select text, only when 'user-select' is not set
	if( doc.body.style.userSelect === '' )
		css += 'body{user-select:text;}';
	// also constrain html root element
	if( doc.documentElement.style.overflowX === '' )
		css += 'html{overflow-x:hidden;}';

	// javascript: links disabled by the sanitize hooks (Balance / High Restricted modes)
	css += '.ohp-disabled-link{cursor:default;}';

	setDocPatchStyle( doc, '__ohpPatchStyle', css );
}

async function removeScriptTagsAndExtScripts( doc: Document ): Promise<void> {
	let allNodes = doc.querySelectorAll( 'script' );
	for( const node of allNodes ) {
		// keep the inert JSON form state block (it is not executable)
		if( node.id === OHP_STATE_ID && node.getAttribute('type') === 'application/json' )
			continue;
		node.parentNode.removeChild( node );
	}

	const linkNodes = doc.querySelectorAll( 'link' );
	for( const node of linkNodes ) {
		if( !node.rel )
			continue;
		
		if( node.rel.contains('script') )
			node.parentNode.removeChild( node );
		else if( node.rel.contains('preload') && node.as && node.as.contains('script') )
			node.parentNode.removeChild( node );
	}
}

async function modifyAnchorTarget( doc: Document, app: App ): Promise<void> {
	let baseElm = doc.querySelector( 'base' );
	if( !baseElm ) {
		baseElm = doc.adoptNode(createEl('base'));
		doc.head.appendChild( baseElm );
	}
	
	// force modify <base>'s target to "_blank" for IFrame
	baseElm.target = "_blank";
		
	const regex = /href\s*=\s*['"]\s*#/igm; // Regex for checking <a href="#xxx">
	// force modify <a>'s target to "_blank" for IFrame
	const aElms = doc.querySelectorAll( 'a' );
	for( const aElm of aElms ) {
		if( aElm.target === '_self' )
			aElm.target = '_blank';
			
		if( !aElm.href )
			continue;
			
		// internal links are prefix with follow:
		// 1. app://obsidian.md/index.html#xxxxx at Desktop version of Obsidian
		// 2. http://localhost/#xxxxx at Mobile version of Obsidian
		if( !regex.test(aElm.outerHTML) ) {
			// external links
			if( !aElm.rel ) {
				aElm.rel = "noopener noreferrer";
			} else {
				if( !aElm.rel.contains('noopener') )
					aElm.rel += ' noopener';
				if( !aElm.rel.contains('noreferrer') )
					aElm.rel += ' noreferrer';
			}

			// Open a relative file in new Tab, Feature Request #27
			// TODO: specific file formats?
			// TODO: check if the href is a relative resource
			aElm.addEventListener( 'click', (evt: KeyboardEvent | MouseEvent) => {
				if( evt.ctrlKey ) {
					evt.preventDefault();
					void app.workspace.openLinkText( aElm.getAttribute('href'), '', true );
				}
			});
		}
	}
}

async function restoreStateBySettings( doc: Document, settings: HtmlPluginSettings ): Promise<void> {
	// zoom is applied via the injected zoom <style> element (see setZoomStyle)
	setZoomStyle( doc, settings.zoomValue );

	if( settings.bgColorEnabled ) {
		doc.body.setAttribute( "bgColor", settings.bgColor );
		doc.body.style.backgroundColor = settings.bgColor;
	}
}

// ----- Auto reload on external file change (fork feature) -----
// Reloads the view when the opened file is modified outside of it. Writes made by
// the form state persistence feature are recognized by content and ignored, so
// saving form state never triggers a reload loop.

export const RELOAD_DEBOUNCE_MS = 300;

export interface ExternalChangeWatcher {
	noteSelfWrite( text: string ): void;
	handleModify(): void;
	dispose(): void;
}

export function createExternalChangeWatcher( opts: {
	readFile: (() => Promise<string>) | null,
	onReload: () => void | Promise<void>,
	delay?: number,
} ): ExternalChangeWatcher {
	const delay = opts.delay ?? RELOAD_DEBOUNCE_MS;
	let timer = 0;
	let lastSelfWrittenText: string | null = null;
	let disposed = false;

	const reload = async () => {
		timer = 0;
		if( disposed )
			return;

		// a self-written file has the very content we wrote last, so comparing the
		// content is race-free - unlike comparing timestamps
		if( lastSelfWrittenText !== null && opts.readFile ) {
			try {
				if( (await opts.readFile()) === lastSelfWrittenText )
					return; // our own form state write, not an external change
			} catch {
				// unreadable - fall through and reload anyway
			}
		}

		if( !disposed )
			await opts.onReload();
	};

	return {
		noteSelfWrite: (text: string) => {
			lastSelfWrittenText = text;
		},
		// external editors and sync often write a file in several steps,
		// so coalesce bursts of events into a single reload
		handleModify: () => {
			if( disposed )
				return;
			if( timer )
				window.clearTimeout( timer );
			timer = window.setTimeout( () => { void reload(); }, delay );
		},
		dispose: () => {
			disposed = true;
			if( timer ) {
				window.clearTimeout( timer );
				timer = 0;
			}
		},
	};
}

// ----- Form state persistence (fork feature) -----
// Stores current values of form elements as an inert JSON <script> block inside
// the HTML file itself, and restores + re-dispatches events on next open.

const OHP_STATE_ID = "ohp-form-state";
const OHP_STATE_RE = /<script type="application\/json" id="ohp-form-state">[\s\S]*?<\/script>/i;

export function parseFormState(text: string): FormState {
 const parsed: unknown = JSON.parse(text);
 const result: FormState = {};
 if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
 for (const [key, value] of Object.entries(parsed)) {
  if (!value || typeof value !== 'object') continue;
  const entry = value as Record<string, unknown>;
  if (typeof entry.c === 'boolean') result[key] = { c: entry.c };
  else if (typeof entry.v === 'string') result[key] = { v: entry.v };
  else if (Array.isArray(entry.m) && entry.m.every((item: unknown) => typeof item === 'string')) result[key] = { m: entry.m };
 }
 return result;
}

function ohpFormStateKey( elm: Element, idx: number ): string {
	return elm.id ? `#${elm.id}` : `@${idx}`;
}

function collectFormState( doc: Document ): FormState {
	const state: FormState = {};
	const elms = doc.querySelectorAll<FormElement>( 'input, textarea, select' );
	for( let idx = 0; idx < elms.length; ++idx ) {
		const elm = elms[idx];
		const key = ohpFormStateKey( elm, idx );
		// NOTE: cross-realm elements (iframe) - use tagName instead of instanceof
		switch( elm.tagName ) {
			case 'INPUT': {
				const type = (elm.getAttribute('type') || 'text').toLowerCase();
				// never persist passwords/files; hidden inputs are script-managed
				if( type === 'password' || type === 'file' || type === 'hidden' )
					break;
				if( type === 'checkbox' || type === 'radio' )
					state[key] = { c: !!(elm as HTMLInputElement).checked };
				else
					state[key] = { v: elm.value };
				break;
			}
			case 'TEXTAREA':
				state[key] = { v: elm.value };
				break;
			case 'SELECT':
				if( (elm as HTMLSelectElement).multiple )
					state[key] = { m: Array.from((elm as HTMLSelectElement).selectedOptions, o => o.value) };
				else
					state[key] = { v: elm.value };
				break;
		}
	}
	return state;
}

function restoreFormState( doc: Document, state: FormState ): void {
	if( !state )
		return;

	const win = doc.defaultView;
	const elms = doc.querySelectorAll<FormElement>( 'input, textarea, select' );
	for( let idx = 0; idx < elms.length; ++idx ) {
		const elm = elms[idx];
		const entry = state[ ohpFormStateKey(elm, idx) ];
		if( !entry )
			continue;

		let changed = false;
		if( ('c' in entry) && elm.tagName === 'INPUT' ) {
			if( (elm as HTMLInputElement).checked !== entry.c ) {
				(elm as HTMLInputElement).checked = entry.c;
				changed = true;
			}
		} else if( ('m' in entry) && elm.tagName === 'SELECT' ) {
			for( const opt of (elm as HTMLSelectElement).options ) {
				const sel = entry.m.indexOf( opt.value ) >= 0;
				if( opt.selected !== sel ) {
					opt.selected = sel;
					changed = true;
				}
			}
		} else if( 'v' in entry ) {
			if( elm.value !== entry.v ) {
				elm.value = entry.v;
				changed = true;
			}
		}

		if( changed ) {
			// let the page's own scripts react to the restored values
			elm.dispatchEvent( new win.Event('input', { bubbles: true }) );
			elm.dispatchEvent( new win.Event('change', { bubbles: true }) );
		}
	}
}

async function setupFormStatePersistence( mainView: MainView ): Promise<void> {
	const iframe = mainView.iframe;
	const doc = iframe.contentDocument || iframe.contentWindow?.document;
	const app = mainView.app;
	const file = mainView.file;
	if( !doc || !app || !file )
		return;

	// restore previously saved state; the JSON block is part of the HTML file,
	// so it is already present in the iframe's DOM
	const stateElm = doc.getElementById( OHP_STATE_ID );
	if( stateElm ) {
		// give the page's scripts a moment to finish initialization
		await new Promise( (resolve) => window.setTimeout(resolve, 150) );
		try {
			restoreFormState( doc, parseFormState(stateElm.textContent) );
		} catch (e) {
			console.warn( 'HTML Reader: could not restore form state', e );
		}
	}

	let saveTimer = 0;
	let lastSavedJson: string | null = null;
	const saveNow = async () => {
		saveTimer = 0;
		try {
			const json = JSON.stringify( collectFormState(doc) ).replace( /</g, '\\u003c' );
			if( json === lastSavedJson )
				return;

			const block = `<script type="application/json" id="${OHP_STATE_ID}">${json}</script>`;
			const text = await app.vault.read( file );
			let newText: string;
			if( OHP_STATE_RE.test(text) )
				newText = text.replace( OHP_STATE_RE, () => block );
			else if( /<\/body>/i.test(text) )
				newText = text.replace( /<\/body>/i, () => `${block}\n</body>` );
			else
				newText = `${text}\n${block}`;

			if( newText !== text ) {
				// tell the file watcher what we wrote, so this modification is not
				// mistaken for an external change and does not trigger a reload
				if( mainView.onSelfWrite )
					mainView.onSelfWrite( newText );
				await app.vault.modify( file, newText );
			}
			lastSavedJson = json;
		} catch (e) {
			console.warn( 'HTML Reader: could not save form state', e );
		}
	};
	const schedule = () => {
		if( saveTimer )
			window.clearTimeout( saveTimer );
		saveTimer = window.setTimeout( () => { void saveNow(); }, 1000 );
	};

	// listeners are attached after restore, so restoring does not re-trigger a save
	doc.addEventListener( 'input', schedule, true );
	doc.addEventListener( 'change', schedule, true );

	mainView.flushFormState = async () => {
		if( saveTimer ) {
			window.clearTimeout( saveTimer );
			saveTimer = 0;
			await saveNow();
		}
	};

	// drop a pending save without writing it - used when the file changed on disk
	// and our in-memory state is stale
	mainView.cancelFormState = () => {
		if( saveTimer ) {
			window.clearTimeout( saveTimer );
			saveTimer = 0;
		}
	};
}

function isUnselectableElement( elm: HTMLElement ): boolean {
	const style = getComputedStyle(elm);
	return ((style.display === 'none') || (elm.offsetWidth === 0))
}

let isAppleSys = isMacPlatform() || isIosPlatform();
function mapNativeHotkeys( app: App, cmdId: string ): Hotkey[] {
	const appAny = app as HotkeyApp;
	const manager = appAny.hotkeyManager;
	let ohks = manager?.getHotkeys?.(cmdId) || manager?.getDefaultHotkeys?.(cmdId);

	const nhks: Hotkey[] = [];
	if( !ohks || ohks.length <= 0 )
		return nhks;
		
	const nhksNoMod: Hotkey[] = [];
	for( let ohk of ohks ) {
		const hk = new Hotkey();
		hk.key = ohk.key;
		hk.modifiers = [];
		if( ohk.modifiers && ohk.modifiers.length > 0 ) {
			for( let mod of ohk.modifiers ) {
				if( mod === 'Mod' ) {
					// replace Obsidian's Mod modifier string to native platform's modifier
					hk.modifiers.push( isAppleSys ? 'Meta' : 'Ctrl' );
				} else {
					hk.modifiers.push( mod );
				}
			}
			nhks.push( hk );
		} else {
			nhksNoMod.push( hk );
		}
	}
	
	return nhks.concat(nhksNoMod); 
}

function checkHotkeyModifier( modifiers: Modifier[], evt: KeyboardEvent | MouseEvent ): boolean {
	if( !modifiers || modifiers.length <= 0 )
		return true;
	
	// https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/getModifierState
	// https://w3c.github.io/uievents-key/#keys-modifier
	// https://github.com/obsidianmd/obsidian-api/blob/bceb489fc25ceba5973119d6e57759d64850f90d/obsidian.d.ts#L2498
	for( let mod of modifiers ) {
		switch( mod ) {
			case 'Ctrl': // Ctrl = Ctrl key for every OS
				if( !evt.ctrlKey )
					return false;
				break;
			case 'Meta': // Meta = Cmd on MacOS and Win key on other OS
				// This key value is used for the "Windows Logo" key and the Apple Command or ⌘ key. 
				if( !evt.metaKey )
					return false;
				break;
			case 'Shift':
				if( !evt.shiftKey )
					return false;
				break;
			case 'Alt':
				if( !evt.altKey ) // This key value is also used for the Apple Option key. 
					return false;
				break;
			case 'Mod': // Mod = Cmd on MacOS/iOS/iPadOS and Ctrl on other OS
				if( isAppleSys ? !evt.metaKey : !evt.ctrlKey)
					return false;
				break;
		}
	}
	return true;
}

async function buildUserInteractiveFacilities( mainView: MainView ): Promise<void> {
	const searchBar: HTMLElement = mainView.searchBar;
	const iframe: FrameView = mainView.iframe;
	const settings: HtmlPluginSettings = mainView.settings;
	
	let isSearchBarVisible: boolean = false, hltAllNodes: boolean = false;
	let curText: string;
	let curIndex: number = -1;
	
	const allMatched: HTMLElement[][] = []; // array of array of mark element(s)
	const tmpMatched: HTMLElement[] = []; // array of temp. mark elements for combining later
	const mark = new Mark( iframe.contentWindow.document.body );
	const addMatched = (node: HTMLElement) => {
		if( isUnselectableElement(node.parentElement) )
			return;
		
		if( node.textContent && node.textContent.length != curText.length ) {
			if( tmpMatched.length <= 0 ) {
				tmpMatched.push( node );
				return;
			}
			
			// check existed tmpMatched array
			let tmpText = "";
			for( let idx = 0; idx < tmpMatched.length; ++idx ) {
				tmpText += tmpMatched[idx].textContent;
				let tmpText2 = tmpText + node.textContent;
				if( tmpText2.length === curText.length ) {
					if( tmpText2.toLowerCase() === curText ) {
						// found all matched elements, then put them to allMatched
						let tmpMA = [];
						for( let i = 0; i <= idx; ++i )
							tmpMA.push( tmpMatched[i] );
							
						tmpMA.push( node );
						allMatched.push( tmpMA );
					} 
					
					// remove compared elements
					for( let i = 0; i <= idx; ++i )
						tmpMatched.shift();
					break;
				}
			}
		} else {
			allMatched.push( new Array(node) );
		}
	}
	const obsOpt = { 
		"element": "span",
		"className": `ohp-temp-search-class ${HIGHLIGHT_CLASS_NAME}`,
		"separateWordSearch": false,
		"acrossElements": true,
		"each" : addMatched
	};
	const tmpOpt = { 
		"element": "span",
		"className": `ohp-temp-search-class`,
		"separateWordSearch": false,
		"acrossElements": true,
		"each" : addMatched
	};
	
	const clearObsMark = (array: HTMLElement[]) => {
		if( !array || array.length <= 0 ) 
			return;
		
		for( let elm of array ) {
			if( elm.classList.contains( HIGHLIGHT_CLASS_NAME ) )
				elm.classList.remove( HIGHLIGHT_CLASS_NAME );
				// elm.classList.toggle( HIGHLIGHT_CLASS_NAME );
		}
	};
	const setObsMark = (array: HTMLElement[]) => {
		if( !array || array.length <= 0 ) 
			return;
			
		for( let elm of array ) {
			if( !elm.classList.contains( HIGHLIGHT_CLASS_NAME ) )
				elm.classList.add( HIGHLIGHT_CLASS_NAME );
		}
	};
	const clearAllMarks = (includeTags: boolean) => {
		if( includeTags ) {
			mark.unmark( obsOpt );
			mark.unmark( tmpOpt );
			hltAllNodes = false;
		} else {
			for( const elm of allMatched ) {
				clearObsMark( elm );
			}
		}
		hltAllNodes = false;
	};
	const setAllMarks = (includeObs: boolean) => {
		if( allMatched.length <= 0 ) {
			if( includeObs )
				mark.mark( curText, obsOpt );
			else
				mark.mark( curText, tmpOpt );
		} else if( includeObs ) {
			for( const elm of allMatched ) {
				setObsMark( elm );
			}
		}
		
		if( allMatched.length > 0 )
			hltAllNodes = true;
	};
	const toggleInputError = (showError: boolean) => {
		if( showError ) {
			clearAllMarks( true );
			if( !input.classList.contains( "mod-no-match" ) )
				input.classList.add( "mod-no-match" );
		} else {
			if( input.classList.contains( "mod-no-match" ) )
				input.classList.remove( "mod-no-match" );
		}
	};
	const findNext = () => {
		if( hltAllNodes )
			clearAllMarks( false );
			
		// no matched
		if( !curText || allMatched.length <= 0 )
			return;
		
		// unmark old node
		if( curIndex >= 0 && curIndex < allMatched.length )
			clearObsMark( allMatched[curIndex] );
		
		if( curIndex + 1 >= allMatched.length )
			curIndex = 0;
		else
			curIndex++;
			
		setObsMark( allMatched[curIndex] );
		(allMatched[curIndex])[0].scrollIntoView( { behavior: 'smooth', block: 'center' } );
	};
	const findPrev = () => {
		if( hltAllNodes )
			clearAllMarks( false );
		 
		// no matched
		if( !curText || allMatched.length <= 0 )
			return;
		
		// unmark old node
		if( curIndex >= 0 && curIndex < allMatched.length )
			clearObsMark( allMatched[curIndex] );
		
		if( curIndex - 1 < 0 )
			curIndex = allMatched.length - 1;
		else
			curIndex--;
		
		setObsMark( allMatched[curIndex] );
		(allMatched[curIndex])[0].scrollIntoView( { behavior: 'smooth', block: 'center' } );
	};
	
	// mark all searching text with tmpOpt/obsOpt
	const findAll = (text: string, markAll: boolean, selObj?: Selection) => {
		clearAllMarks( true );
		
		allMatched.length = 0; // clear array to empty
		tmpMatched.length = 0;
		curText = text;
		if( markAll )
			mark.mark( curText, obsOpt );
		else 
			mark.mark( curText, tmpOpt );
			
		if( allMatched.length <= 0 ) {
			toggleInputError( true ); // found nothing
		} else {
			// update curIndex
			if( curIndex > allMatched.length )
				curIndex = allMatched.length - 1;
			else if( selObj && selObj.anchorNode ) {
				// select nearest element as curIndex
				const sibNode = (selObj.anchorNode as Element).nextElementSibling || selObj.anchorNode.parentElement;
				if( sibNode && sibNode.nodeName === 'SPAN' && sibNode.classList.contains('ohp-temp-search-class') ) {
					for( let idx = 0; idx < allMatched.length; ++idx ) {
						for( let node of allMatched[idx] ) {
							if( node.isSameNode(sibNode) ) { // found next node
								if( idx >= 1 )
									curIndex = idx - 1;
								else 
									curIndex = idx;
								return;
							}
						}
					}
				}
			}
		}
	};
	
	const checkAndUpdateMatches = () => {
		let newText = input.value.trim().toLowerCase();
		if( newText === curText )
			return;
		
		// newText !== curText, so update related bookkeeping data
		toggleInputError( false );
		if( !newText ) {
			// newText is null or an empty string
			clearAllMarks( true );
		} else {
			findAll( newText, false );
		}
		curText = newText;
	};
	
	const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
	iframe.contentWindow.focus();
	
	// add MenuItem polyfill methods
	mainView.openSearch = () => {
		searchBar.classList.remove( 'html-studio-search-hidden' ); // show Search box
		isSearchBarVisible = true;
		input.focus();
		
		let newText = curText;
		const selObj = iframe.contentWindow.getSelection();
		if( selObj ) // get selected text for newText
			newText = selObj.toString().trim().toLowerCase();
		
		let reIndex = false;
		if( newText && newText !== curText ) {
			findAll( newText, false, selObj );
			reIndex = true;
		}			
		
		if( !curText )
			return;
		
		input.value = curText;
		if( reIndex ) {
			// search new text
			findNext();
			return;
		}
		
		if( hltAllNodes ) {
			setAllMarks( true );
		} else if( curIndex >= 0 && curIndex < allMatched.length ) {
			setObsMark( allMatched[curIndex] );
			(allMatched[curIndex])[0].scrollIntoView( { behavior: 'smooth', block: 'center' } );
		}
	};
	mainView.ZoomIn = () => {
		settings.zoomValue = NP.plus( settings.zoomValue, 0.1 );
		setZoomStyle( iframeDoc, settings.zoomValue );
		iframe.contentWindow.focus();
	};
	mainView.ZoomOut = () => {
		let scaleValue = NP.minus( settings.zoomValue, 0.1 );
		if( scaleValue <= 0.1 )
			scaleValue = 0.1;
		settings.zoomValue = scaleValue;
		setZoomStyle( iframeDoc, settings.zoomValue );
		iframe.contentWindow.focus();
	};
	mainView.ResetZoom = () => {
		settings.zoomValue = 1.0;
		// fork fix: clear transform so position:fixed works again after reset
		setZoomStyle( iframeDoc, settings.zoomValue );
		iframe.contentWindow.focus();
	};
	
	// build hotkeys from Obsidian's global hotkeys settings
	const hksSearch = mapNativeHotkeys( mainView.app, 'editor:open-search' );
	const hksZoomIn = mapNativeHotkeys( mainView.app, 'window:zoom-in' );
	const hksZoomOut = mapNativeHotkeys( mainView.app, 'window:zoom-out' );
	const hksResetZoom = mapNativeHotkeys( mainView.app, 'window:reset-zoom' );
	
	// add event handlers
	const input = searchBar.querySelector<HTMLInputElement>( '#ohpSearchInput' );
	input.addEventListener( 'keyup', (evt) => {
		if( (evt.altKey && evt.key === 'Enter') ) { // handle "select all" command when press Alt+Enter
			sall.click();
		}		
		else if( evt.key === 'Enter' ) { // when press Enter key then perform search next
			next.click();
		}
	} );
	const next = searchBar.querySelector<HTMLButtonElement>( '#ohpSearchNext' );
	next.addEventListener( 'click', (evt) => {
		checkAndUpdateMatches();
		findNext();
	} );
	setIcon( next, 'lucide-arrow-down' );
	const prev = searchBar.querySelector<HTMLButtonElement>( '#ohpSearchPrev' );
	prev.addEventListener( 'click', (evt) => {
		checkAndUpdateMatches();
		findPrev();
	} );
	setIcon( prev, 'lucide-arrow-up' );
	const sall = searchBar.querySelector<HTMLButtonElement>( '#ohpSearchSelectAll' );
	sall.addEventListener( 'click', (evt) => {
		checkAndUpdateMatches();
		if( !curText ) {
			clearAllMarks( true );
		} else {
			setAllMarks( true );
		}
	} );
	setIcon( sall, 'lucide-text-select' );
	const exit = searchBar.querySelector<HTMLElement>( '#ohpSearchExit' );
	exit.addEventListener( 'click', (evt) => {
		// clear highlight marks, but keep curText and tmp class
		let preAllNodes = hltAllNodes;
		clearAllMarks( false );
		hltAllNodes = preAllNodes;
		
		searchBar.classList.add( 'html-studio-search-hidden' ); // hide Search bar
		isSearchBarVisible = false;
		iframe.contentWindow.focus();
	} );
	setIcon( exit, 'lucide-x' );
	searchBar.addEventListener( 'keydown', (evt) => {
		if( evt.shiftKey && evt.key === 'F3' ) {
			// search previous Shift+F3
			prev.click();
		}
		
		// else if( evt.key === 'F3' ) {
		else if( evt.key === 'F3' ) {
			// search next F3
			next.click();
		}
		else if( evt.key === 'Escape' ) {
			// close search box
			exit.click();
		}
	} );
	
	iframe.contentWindow.addEventListener( 'keydown', (evt) => {
		if( evt.shiftKey && evt.key === 'F3' ) {
			// search previous Shift+F3
			if( isSearchBarVisible )
				prev.click();
		}		
		else if( evt.altKey && evt.key === 'Enter' ) {
			// search select all Alt+Enter
			if( isSearchBarVisible )
				sall.click();
		}
		else if( evt.key === 'F3' ) {
			// search next F3
			if( isSearchBarVisible )
				next.click();
		}	
		else if( evt.key === 'F5' ) {
			// Refresh whole HTML page, Feature request #28
			//app.workspace.activeLeaf.rebuildView(); // OBSOLETE
			// NOTE: 'this' is not the view inside this handler, so go through mainView
			mainView.app.workspace.getActiveViewOfType(HtmlView)?.reloadFileOnDemand();
		}
		else if( evt.key === 'Escape' ) {
			// close search bar
			if( isSearchBarVisible )
				exit.click();
		}
		
		else {
			// ignore Mod keys
			switch( evt.key ) {
				case 'Control':
				case 'Meta':
				case 'Shift':
				case 'Alt':
					return;
			}
			
			const ek = evt.key.toUpperCase();
			// match other
			if( hksSearch && hksSearch.length > 0 ) {
				for( let hk of hksSearch ) {
					if( checkHotkeyModifier(hk.modifiers, evt) && ek === hk.key ) {
						evt.preventDefault();
						mainView.openSearch();
						return;
					}
				}
			}
			
			if( hksZoomIn && hksZoomIn.length > 0 ) {
				for( let hk of hksZoomIn ) {
					if( checkHotkeyModifier(hk.modifiers, evt) && ek === hk.key ) {
						evt.preventDefault();
						mainView.ZoomIn();
						return;
					}
				}
			}
			
			if( hksZoomOut && hksZoomOut.length > 0 ) {
				for( let hk of hksZoomOut ) {
					if( checkHotkeyModifier(hk.modifiers, evt) && ek === hk.key ) {
						evt.preventDefault();
						mainView.ZoomOut();
						return;
					}
				}
			}
			
			if( hksResetZoom && hksResetZoom.length > 0 ) {
				for( let hk of hksResetZoom ) {
					if( checkHotkeyModifier(hk.modifiers, evt) && evt.key === hk.key ) {
						evt.preventDefault();
						mainView.ResetZoom();
						return;
					}
				}
			}
		}
	});
	
	// insert HIGHLIGHT_STYLE into Document
	let hlt_style = iframe.contentDocument.createElementNS("http://www.w3.org/1999/xhtml", "style") as HTMLStyleElement;
	hlt_style.textContent = HIGHLIGHT_STYLE;
	if( iframe.contentDocument.body.children.length > 0 )
		iframe.contentDocument.body.insertBefore( hlt_style, iframe.contentDocument.body.children[0] );
	else
		iframe.contentDocument.body.appendChild( hlt_style );


	if( !settings.zoomByWheelAndGesture )
		return;
		
	// settings.zoomByWheelAndGesture is enabled
	iframe.contentWindow.addEventListener( 'wheel', (evt) => {
		if( !evt.ctrlKey )
			return;
		
		evt.preventDefault(); // prevent scrolling page	
		
		const cy = evt.clientY, py = evt.pageY, delta = evt.deltaY;
		let origPy = NP.divide( py, settings.zoomValue );
		if( delta < 0 )
			mainView.ZoomIn();
		else if( delta > 0 )
			mainView.ZoomOut();
		
		if( py > cy ) {
			iframe.contentWindow.scroll( { top: NP.minus(NP.times(origPy, settings.zoomValue), cy), behavior: "auto",} );
		}
	}, { passive: false });
	
	// cal. distance between two touch points
	const getTouchDistance = (touches: TouchList) => {
		const touch1 = touches[0];
		const touch2 = touches[1];
		const dx = NP.minus(touch1.clientX, touch2.clientX);
		const dy = NP.minus(touch1.clientY, touch2.clientY);
		return Math.sqrt(dx * dx + dy * dy);
	};
	
	// let pointX: number = 0, pointY: number = 0, mouseX: number, mouseY: number;
	let pinchStartDistance: number = 0, pinchPageY: number = 0, pinchClientY = 0;
	let touchMoving: number = 0;
	iframe.contentWindow.addEventListener( 'touchstart', (evt) => {
		// only handle two finger gesture
		if( evt.touches.length === 2 ) {
			evt.preventDefault(); // prevent touchstart event
			pinchStartDistance = getTouchDistance( evt.touches );
			// set pinch start page/client y
			pinchClientY = NP.divide( NP.plus(evt.touches[0].clientY, evt.touches[1].clientY), 2 );
			pinchPageY =  NP.divide( NP.plus(evt.touches[0].pageY, evt.touches[1].pageY), 2 );
		}
	}, { passive: false });
	
	iframe.contentWindow.addEventListener( 'touchmove', (evt) => {
		if( evt.touches.length !== 2 ) // TouchEvent
			return;
			
		if( evt.cancelable ) {
			evt.preventDefault();
			evt.stopPropagation();
		}
		if( touchMoving++ !== 3 )
			return;
		touchMoving++;
		
		const pinchDistance = getTouchDistance( evt.touches );
		const cy = pinchClientY, py = pinchPageY;
		let origPy = NP.divide( py, settings.zoomValue );
		if( pinchDistance > pinchStartDistance ) {
			mainView.ZoomIn();
		} else if( pinchDistance < pinchStartDistance ) {
			mainView.ZoomOut();
		}
		pinchStartDistance = pinchDistance;

		if( py > cy ) {
			pinchPageY = NP.times( origPy, settings.zoomValue );
			iframe.contentWindow.scroll( { top: NP.minus( pinchPageY, cy ), behavior: "auto", } );
		}
		
		touchMoving = 0;
	}, { passive: false });
}


// https://github.com/obsidianmd/obsidian-api/blob/bceb489fc25ceba5973119d6e57759d64850f90d/obsidian.d.ts#LL1555C18-L1555C25
class Hotkey {
	// https://github.com/obsidianmd/obsidian-api/blob/bceb489fc25ceba5973119d6e57759d64850f90d/obsidian.d.ts#L2498
	public modifiers: Modifier[];
	public key: string;
}



// const HIGHLIGHT_CLASS_NAME: string = 'obsidian-search-match-highlight';
const HIGHLIGHT_CLASS_NAME: string = 'obsidian-search-match-mark'; // block mark for across elements
 // block mark for across elements

const MAINVIEW_HTML: string = `
<div class="document-search-container html-studio-search-container html-studio-search-hidden" width="100%" id="ohpMainView">
  <div class="document-search">
    <input class="document-search-input" type="search" placeholder="${ohpT("editor.search.placeholder-find", "Find…")}" id="ohpSearchInput">
    <div class="document-search-buttons">
      <button class="document-search-button" aria-label="${ohpT("editor.search.label-previous", "Previous")} ${isAppleSys ? "⇧F3" : "Shift + F3"}" aria-label-position="top" id="ohpSearchPrev"></button>
      <button class="document-search-button" aria-label="${ohpT("editor.search.label-next", "Next")} F3" aria-label-position="top" id="ohpSearchNext"></button>
      <button class="document-search-button" aria-label="${ohpT("editor.search.label-find-all", "Find all")} ${isAppleSys ? "⌥Enter" : "Alt + Enter"}" aria-label-position="top" id="ohpSearchSelectAll"></button>
	  <span class="document-search-close-button" aria-label="${ohpT("editor.search.label-exit-search", "Close search")}" aria-label-position="top" id="ohpSearchExit"></span>
    </div>
  </div>
</div>

<iframe style="border: none; flex-grow: 1; width: 100%; overflow-x: hidden; overflow-y: auto;" loading="eager" margin="0" padding="0"  width="100%" height="100%" id="ohpIframe">
</iframe>
`;

const HIGHLIGHT_STYLE: string = `

  span.obsidian-search-match-highlight {
    box-shadow: 0 0 0px 3px hsl(254, 80%, 68%);
    mix-blend-mode: darken;
	border-radius: 2px;
  }
  span.obsidian-search-match-mark {
    background-color: mark;
    color: marktext;
	border-radius: 2px;
  }

`;

// https://github.com/cure53/DOMPurify
// https://github.com/DefinitelyTyped/DefinitelyTyped/blob/master/types/dompurify/index.d.ts
// for Text Mode HtmlPluginOpMode.Text
const textModeConfig: import("dompurify").Config = {
	WHOLE_DOCUMENT: true,
	
	// Default TAGs ATTRIBUTEs allow list & blocklist https://github.com/cure53/DOMPurify/wiki/Default-TAGs-ATTRIBUTEs-allow-list-&-blocklist
	// allowed tags https://github.com/cure53/DOMPurify/blob/main/src/tags.js
	
	ADD_TAGS: [ 'meta', 'noscript', 'slot' ],
	FORBID_TAGS: [ 'a', 'area', 'audio', 'button', 'canvas', 'datalist', 'img', 'input', 'map', 'menu', 'menuitem', 'nobr', 'object', 'picture', 'source', 'style', 'textarea', 'track', 'video',
		// 'svg',
	],
	
	// allowed attributes https://github.com/cure53/DOMPurify/blob/main/src/attrs.js

	ADD_ATTR: [ 'target', 'charset', 'contenteditable', 'dirname', 'http-equiv', 'sandbox', 'wrap', 'shadowroot', ],
	FORBID_ATTR: [ 'accept', 'action', 'autopictureinpicture', 'autoplay', 'background', 'capture', 'controls', 'controlslist', 'crossorigin', 'decoding', 'default', 'download', 'href', 'hreflang', 'inputmode', 'integrity', 'ismap', 'loop', 'media', 'method', 'novalidate', 'pattern', 'playsinline', 'poster', 'preload', 'spellcheck', 'shape', 'sizes', 'src', 'style', 'type', 'usemap', ],
	
	CUSTOM_ELEMENT_HANDLING: {
		tagNameCheck: (_tagName: string) => true, // allow all tags with custom element format "xxx-yyy"
		attributeNameCheck: undefined, // default / standard attribute allow-list is used
		allowCustomizedBuiltInElements: true, // customized built-ins are allowed
	},
	
	// the USE_PROFILES setting will override the ALLOWED_TAGS setting so don't use them together
	USE_PROFILES: {html: true},
};

// for High Restricted Mode HtmlPluginOpMode.HighRestricted
const hrModeConfig: import("dompurify").Config = {
	WHOLE_DOCUMENT: true,
	ADD_TAGS: [ 'link', 'meta', 'slot' ],
	ADD_ATTR: [ 'charset', 'content', 'http-equiv', 'sandbox', 'shadowroot' ],
	ADD_DATA_URI_TAGS: ['a', 'area', 'img', 'link'],
	
	// allow external protocol handlers in URL attributes (default is false, be careful, XSS risk)
	// by default only http, https, ftp, ftps, tel, mailto, callto, cid and xmpp are allowed.
	// ALLOW_UNKNOWN_PROTOCOLS: true,
	ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|cid|xmpp|app):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
	// extend the existing array of elements that are safe for URI-like values (be careful, XSS risk)
	//ADD_URI_SAFE_ATTR: ['my-attr']
	
	CUSTOM_ELEMENT_HANDLING: {
		tagNameCheck: (_tagName: string) => true, // allow all tags with custom element format "xxx-yyy"
		attributeNameCheck: undefined, // default / standard attribute allow-list is used
		allowCustomizedBuiltInElements: true, // customized built-ins are allowed
	},
};

// for Balance Mode HtmlPluginOpMode.Balance
export const BM_ALLOWED_ATTRS = [
	// default allowed attributes of sanitize-html
	'center', 'target',

	// extra allowed attributes from DOMPurify
	// https://github.com/cure53/DOMPurify/blob/main/src/attrs.js
	'accept', 'action', 'align', 'alt', 'autocapitalize', 'autocomplete', 'autopictureinpicture', 'autoplay', 'background', 'bgcolor', 'border', 'capture', 'cellpadding', 'cellspacing', 'checked', 'cite', 'class', 'clear', 'color', 'cols', 'colspan', 'controls', 'controlslist', 'coords', 'crossorigin', 'datetime', 'decoding', 'default', 'dir', 'disabled', 'disablepictureinpicture',   'disableremoteplayback', 'download', 'draggable', 'enctype', 'enterkeyhint', 'face', 'for', 'headers', 'height', 'hidden', 'high', 'href', 'hreflang', 'id', 'inputmode', 'integrity', 'ismap','kind', 'label', 'lang', 'list', 'loading', 'loop', 'low', 'max', 'maxlength', 'media', 'method', 'min','minlength', 'multiple', 'muted', 'name', 'nonce', 'noshade', 'novalidate', 'nowrap', 'open', 'optimum', 'pattern', 'placeholder', 'playsinline', 'poster', 'preload', 'pubdate', 'radiogroup', 'readonly', 'rel', 'required', 'rev', 'reversed', 'role', 'rows', 'rowspan', 'spellcheck', 'scope', 'selected', 'shape',  'size', 'sizes', 'span', 'srclang', 'start', 'src', 'srcset', 'step', 'style', 'summary',  'tabindex', 'title', 'translate', 'type', 'usemap', 'valign', 'value', 'width', 'xmlns', 'slot',
	// SVG
	'accent-height', 'accumulate', 'additive', 'alignment-baseline', 'ascent', 'attributename',  'attributetype', 'azimuth', 'basefrequency', 'baseline-shift', 'begin', 'bias', 'by', 'class', 'clip', 'clippathunits', 'clip-path', 'clip-rule', 'color', 'color-interpolation', 'color-interpolation-filters', 'color-profile', 'color-rendering', 'cx', 'cy', 'd', 'dx', 'dy', 'diffuseconstant', 'direction', 'display', 'divisor', 'dur', 'edgemode', 'elevation', 'end', 'fill', 'fill-opacity', 'fill-rule', 'filter', 'filterunits', 'flood-color','flood-opacity', 'font-family', 'font-size', 'font-size-adjust', 'font-stretch', 'font-style', 'font-variant', 'font-weight', 'fx', 'fy', 'g1', 'g2', 'glyph-name', 'glyphref', 'gradientunits', 'gradienttransform', 'image-rendering', 'in', 'in2', 'k', 'k1', 'k2', 'k3', 'k4', 'kerning', 'keypoints', 'keysplines', 'keytimes', 'lengthadjust', 'letter-spacing', 'kernelmatrix', 'kernelunitlength', 'lighting-color', 'local', 'marker-end', 'marker-mid', 'marker-start', 'markerheight', 'markerunits', 'markerwidth', 'maskcontentunits', 'maskunits', 'mask', 'mode', 'numoctaves', 'offset', 'operator', 'opacity', 'order', 'orient', 'orientation', 'origin', 'overflow', 'paint-order', 'path', 'pathlength', 'patterncontentunits', 'patterntransform', 'patternunits', 'points', 'preservealpha', 'preserveaspectratio', 'primitiveunits', 'r', 'rx', 'ry', 'radius', 'refx', 'refy',  'repeatcount', 'repeatdur', 'restart', 'result', 'rotate', 'scale', 'seed', 'shape-rendering', 'specularconstant', 'specularexponent', 'spreadmethod', 'startoffset', 'stddeviation', 'stitchtiles', 'stop-color', 'stop-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'stroke', 'stroke-width', 'surfacescale', 'systemlanguage', 'tabindex', 'targetx', 'targety', 'transform', 'transform-origin', 'text-anchor', 'text-decoration', 'text-rendering', 'textlength', 'u1', 'u2', 'unicode', 'values', 'viewbox', 'visibility', 'version', 'vert-adv-y', 'vert-origin-x', 'vert-origin-y', 'word-spacing', 'wrap', 'writing-mode', 'xchannelselector', 'ychannelselector', 'x', 'x1', 'x2', 'y', 'y1', 'y2', 'z', 'zoomandpan',
	// mathML is not supported by Obsidian/Chrome/Chromium, ref: https://caniuse.com/mathml
	//'accent', 'accentunder', 'bevelled', 'close', 'columnsalign', 'columnlines', 'columnspan', 'denomalign', 'depth', 'displaystyle', 'encoding', 'fence', 'frame', 'largeop', 'length', 'linethickness', 'lspace', 'lquote', 'mathbackground', 'mathcolor', 'mathsize', 'mathvariant', 'maxsize', 'minsize', 'movablelimits', 'notation', 'numalign', 'open', 'rowalign', 'rowlines', 'rowspacing', 'rowspan', 'rspace', 'rquote', 'scriptlevel', 'scriptminsize', 'scriptsizemultiplier', 'selection', 'separator', 'separators', 'stretchy', 'subscriptshift', 'supscriptshift', 'symmetric', 'voffset',
	// XML
	'xlink:href', 'xml:id', 'xlink:title', 'xml:space', 'xmlns:xlink',

	// default allowed attributes by this plugin
	'async', 'charset', 'collapse', 'collapsed', 'content', 'data', 'defer', 'external', 'frameborder', 'http-equiv', 'property', 'sandbox', 'scoped', 'scrolling', 'shadowroot', 'text', 'url', 'var',
	'aria-*', 'data-*', 'href-*', 'src-*', 'style-*',
];

