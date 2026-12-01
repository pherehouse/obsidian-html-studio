// srcdoc links resolve against the injected <base>, so fragment navigation must
// update the iframe itself instead of following that base URL in a new window.
export function handleInternalAnchorClick(evt: MouseEvent): void {
	if( evt.defaultPrevented )
		return; // The page's own tab/router handler already handled this click.

	const anchor = evt.composedPath().find(
		(node) => (node as Element).nodeName?.toUpperCase() === 'A'
	) as Element | undefined;
	const href = anchor?.getAttribute('href');
	if( !href || !href.trimStart().startsWith('#') )
		return;

	const fragment = href.trimStart();
	const root = anchor.getRootNode() as Document | ShadowRoot;
	if( root.nodeType === 9 ) {
		// Hash routers need hashchange even when no element has this ID.
		evt.preventDefault();
		(root as Document).location.hash = fragment;
		return;
	}

	// Shadow-root anchors cannot use the document's fragment navigation.
	let id = fragment.slice(1);
	try { id = decodeURIComponent(id); } catch { /* Keep the literal ID when percent encoding is malformed. */ }
	const target = root.getElementById(id);
	if( target ) {
		evt.preventDefault();
		target.scrollIntoView();
	}
}
