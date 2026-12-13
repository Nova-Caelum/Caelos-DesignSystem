#!/usr/bin/env node

import http from 'node:http';

const source = process.env.CAELOS_FIXTURE_PAGE ?? `<!doctype html><html><body><main><button type="button" onclick="this.textContent='Done'">Run</button></main></body></html>`;
const server = http.createServer((_request, response) => {
  if (_request.url.startsWith('/preview/') && _request.url !== '/preview/screen') {
    response.writeHead(404);
    return response.end();
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(source);
});

server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  process.send?.({ url: `http://127.0.0.1:${address.port}` });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
