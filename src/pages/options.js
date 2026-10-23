// The browser's "Extension options" entry opens this page, which hands over to the manager's
// Settings view. A separate page is used because the browser ignores a #fragment when it
// reuses an already open options tab.
location.replace('manager.html#settings');
