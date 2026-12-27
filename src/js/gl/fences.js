// Keeps a phone's page from running ahead of its GPU.
//
// Android draws the page itself, and every tap's response, on the GPU the
// visualizer uses. Hand it frames faster than it can light them and they
// queue up: the whole app then answers a second or more late, which feels
// like a hang. So at most two frames are on their way at any time, and a
// GPU that takes long over one is left some time for the page after it.

const AHEAD = 2;
const GIVE_UP = 2000; // ms; a fence that never reports mustn't stop the show
const LONG = 24; // ms; past this a frame crowds out the page
const SHARE = 0.35; // of a long frame's time, left free after it

export function createFences(gl) {
  const sent = []; // { sync, at }
  let restUntil = 0;
  return {
    /** Marks the end of a frame's drawing. */
    mark(now) {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) return;
      gl.flush();
      sent.push({ sync, at: now });
    },
    /** Whether the GPU still has enough to do. */
    busy(now) {
      while (sent.length) {
        const f = sent[0];
        const took = now - f.at;
        if (took < GIVE_UP && gl.getSyncParameter(f.sync, gl.SYNC_STATUS) !== gl.SIGNALED) break;
        gl.deleteSync(f.sync);
        sent.shift();
        if (took > LONG * AHEAD) restUntil = now + Math.min(120, (took / AHEAD) * SHARE);
      }
      return sent.length >= AHEAD || now < restUntil;
    },
  };
}
