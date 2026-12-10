/** A normal quit waits for the owned backend to finish its 10s drain and three 3s close steps. */
async function shutdownOwnedServer(child, token, { graceMs = 22_000, forceWaitMs = 2_000, onError } = {}) {
  const hasExited = () => child.exitCode !== null || child.signalCode !== null;
  if (!child || hasExited()) return 'exited';

  let observeExit;
  const exited = new Promise(resolve => {
    observeExit = () => resolve(true);
    child.once('exit', observeExit);
  });
  const waitForExit = async timeoutMs => {
    let timer;
    try {
      return await Promise.race([exited, new Promise(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  };

  try {
    try {
      if (child.connected) child.send({ type: '4torm:shutdown', token }, error => { if (error) onError?.(error); });
    } catch (error) { onError?.(error); }
    if (await waitForExit(graceMs) || hasExited()) return 'exited';
    try { child.kill('SIGKILL'); }
    catch (error) { onError?.(error); }
    return await waitForExit(forceWaitMs) || hasExited() ? 'forced' : 'unconfirmed';
  } finally { child.off('exit', observeExit); }
}

module.exports = { shutdownOwnedServer };
