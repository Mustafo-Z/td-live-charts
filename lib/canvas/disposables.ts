// Everything the chart registers with the browser goes through this list, so
// destroy() can release all of it in one place and a test can prove it.

export class Disposables {
  #undo: Array<() => void> = [];

  add(undo: () => void): void {
    this.#undo.push(undo);
  }

  listen(target: EventTarget, type: string, fn: (e: any) => void, options?: AddEventListenerOptions): void {
    target.addEventListener(type, fn, options);
    this.add(() => target.removeEventListener(type, fn, options));
  }

  dispose(): void {
    for (const undo of this.#undo.splice(0).reverse()) undo();
  }
}
