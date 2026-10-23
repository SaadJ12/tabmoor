// Placeholder shown for a restored tab. It uses almost no memory, takes the saved title and
// icon, and loads the real page the first time the tab becomes visible.
const params = new URLSearchParams(location.search);
const target = params.get('u') || '';
const title = params.get('t') || '';

// Only ever navigate to web addresses, so this page cannot be used to run script or open
// other schemes through a crafted link.
const isWebAddress = /^https?:\/\//i.test(target);

document.title = title || target || 'Saved tab';
document.getElementById('title').textContent = title || target || 'Saved tab';
document.getElementById('address').textContent = target;

if (isWebAddress) {
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.href = `${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(target)}&size=32`;
  document.head.appendChild(icon);
}

let started = false;
function load() {
  if (started || !isWebAddress) return;
  started = true;
  location.replace(target); // replace, so Back does not return to this placeholder
}

document.getElementById('open').addEventListener('click', (event) => {
  event.preventDefault();
  load();
});

if (document.visibilityState === 'visible') {
  load();
} else {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') load();
  });
}
