// pushState/replaceState do not emit hashchange. Observe both APIs as well as
// browser traversal so scripted routers and ordinary fragment links are tracked.
export function observeFrameNavigation(
	win: Window,
	onNavigate: (hash: string, replace: boolean) => void,
): () => void {
	const report = () => onNavigate(win.location.hash, false);
	win.addEventListener('hashchange', report);
	win.addEventListener('popstate', report);
	const history = win.history;
	// Preserve identity for cleanup; wrappers explicitly apply the History receiver.
	// eslint-disable-next-line @typescript-eslint/unbound-method -- Preserve original identity; called with apply below.
	const pushState = history.pushState;
	// eslint-disable-next-line @typescript-eslint/unbound-method -- Preserve original identity; called with apply below.
	const replaceState = history.replaceState;
	const normalize = (args: Parameters<History['pushState']>) => {
		// A fragment passed to pushState would otherwise resolve against the
		// resource <base>, which is a different origin from about:srcdoc.
		if( typeof args[2] === 'string' && args[2].trimStart().startsWith('#') )
			args[2] = win.location.href.split('#')[0] + args[2].trimStart();
		return args;
	};
	const push: History['pushState'] = function(...args) {
		pushState.apply(this, normalize(args));
		onNavigate(win.location.hash, false);
	};
	const replace: History['replaceState'] = function(...args) {
		replaceState.apply(this, normalize(args));
		onNavigate(win.location.hash, true);
	};
	history.pushState = push;
	history.replaceState = replace;
	return () => {
		win.removeEventListener('hashchange', report);
		win.removeEventListener('popstate', report);
		if( history.pushState === push ) history.pushState = pushState;
		if( history.replaceState === replace ) history.replaceState = replaceState;
	};
}
