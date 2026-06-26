const listeners = new Set();

function subscribe(response) {
  listeners.add(response);
  response.on('close', () => listeners.delete(response));
}

function publish(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  listeners.forEach((response) => {
    try {
      response.write(payload);
    } catch {
      listeners.delete(response);
    }
  });
}

module.exports = {
  publish,
  subscribe
};
