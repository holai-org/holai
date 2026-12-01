/**
 * Runs a promise with a time limit; rejects with `message` when it takes too long.
 */
async function withTimeout(promise, ms, message = 'operation timed out') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  if (typeof timer.unref === 'function') timer.unref();
  try {
    return await Promise.race([Promise.resolve(promise), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Wraps an async express handler so rejections reach the error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { withTimeout, wrap };
