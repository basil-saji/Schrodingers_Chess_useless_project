// The host passes the matching content-hashed WASM URL in the fragment.
{
  const offlineNode = typeof self === 'undefined';
  const queue = [];
  const report = line => offlineNode ? console.log(line) : self.postMessage(line);
  const options = {print: report, printErr: report};
  if (!offlineNode) {
    options.locateFile = () => decodeURIComponent(self.location.hash.slice(1));
    self.onmessage = event => receive(event.data);
  } else {
    require('node:readline').createInterface({input: process.stdin}).on('line', receive);
  }
  let engine;
  function receive(command) {
    if (engine) engine.queue.put(command);
    else queue.push(command);
  }
  FairyStockfish(options).then(module => {
    engine = module;
    for (const command of queue.splice(0)) receive(command);
  }).catch(error => report('info string CRITICAL ERROR ' + error));
}
