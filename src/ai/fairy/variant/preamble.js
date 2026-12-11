// A single consumer for Fairy-Stockfish's Asyncify UCI input.
Module.queue = {
  messages: [],
  resolve: null,
  get() {
    if (this.messages.length) return Promise.resolve(this.messages.shift());
    return new Promise(resolve => { this.resolve = resolve; });
  },
  put(command) {
    if (!this.resolve) { this.messages.push(command); return; }
    const resolve = this.resolve;
    this.resolve = null;
    resolve(command);
  },
};
