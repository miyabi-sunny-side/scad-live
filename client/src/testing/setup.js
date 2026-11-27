// What every test of the client runs in: jsdom, with the Web APIs the page calls that jsdom
// lacks. They do as little as the page needs.
import { afterEach, beforeEach } from 'vitest';

/**
 * The modal dialog as a browser keeps it: shown with `open`, and on closing it gives the focus
 * back to what had it before and tells the page (`close`). jsdom has neither method.
 */
const installDialog = () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.returnFocus = document.activeElement;
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.removeAttribute('open');
    const back = this.returnFocus;
    this.returnFocus = null;
    back?.focus();
    this.dispatchEvent(new Event('close'));
  };
};

// what a page whose test has ended still opens: a stream that never says anything
globalThis.EventSource ??= class {
  addEventListener() {}
  close() {}
};

beforeEach(() => {
  installDialog();
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  document.body.innerHTML = '';
});
