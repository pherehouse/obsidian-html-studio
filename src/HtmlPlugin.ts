import { Plugin, WorkspaceLeaf } from 'obsidian';
import { HtmlView, showError, HTML_FILE_EXTENSIONS, VIEW_TYPE_HTML, MHTML_FILE_EXTENSIONS } from './HtmlView';
import { HtmlPluginSettings, HtmlSettingTab, DEFAULT_SETTINGS } from './HtmlPluginSettings';

export default class HtmlPlugin extends Plugin {
	settings!: HtmlPluginSettings;

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_HTML, (leaf: WorkspaceLeaf) => {
			return new HtmlView(leaf, this.settings);
		});

		try {
			if( this.settings.mhtmlSupport ) {
				// Support MHTML, Feature request #19
				for( let i = 0; i < MHTML_FILE_EXTENSIONS.length; ++i )
					HTML_FILE_EXTENSIONS.push( MHTML_FILE_EXTENSIONS[i] );
			}

			if( this.settings.extraFileExt !== '' ) {
				let efe = this.settings.extraFileExt.split(",").map(s => s.trim()).filter(s => s.length > 0); // Array<string>
				if( efe && efe.length > 0 ) {
					for( let i = 0; i < efe.length; ++i )
						HTML_FILE_EXTENSIONS.push( efe[i] );
				}
			}

			this.registerExtensions(HTML_FILE_EXTENSIONS, VIEW_TYPE_HTML);
		} catch {
			await showError(`File extensions ${HTML_FILE_EXTENSIONS.join(", ")} had been registered by other plugin!`);
		}

		this.addSettingTab(new HtmlSettingTab(this.app, this));
	}

	onunload() {
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData() as Partial<HtmlPluginSettings>);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
