// Tells every open extension page (popup, manager) that stored data changed, so they can refresh.
// BroadcastChannel works between extension pages and the service worker; if it is missing
// the pages simply refresh on their next action.
const NAME = 'tabanchor';

export function notifyChanged() {
  try {
    const channel = new BroadcastChannel(NAME);
    channel.postMessage({ type: 'changed' });
    channel.close();
  } catch {
    /* not available */
  }
}

export function onChanged(callback) {
  try {
    const channel = new BroadcastChannel(NAME);
    channel.onmessage = (event) => {
      if (event.data?.type === 'changed') callback();
    };
    return () => channel.close();
  } catch {
    return () => {};
  }
}
