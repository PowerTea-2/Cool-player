// Shader programs, shared by every theme's renderer.
//
// Building a theme's dozen programs can take a phone seconds, and asking
// the driver whether one is done waits for it. So they are only ordered
// here, and the renderer calls step() once a frame until all are ready:
// built side by side where the driver can say when it's finished, one a
// frame on a phone that can't, and all at once elsewhere.

import { isPhone } from "../phone.js";

const source = (src) => src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n");

function start(gl, job) {
  const p = (job.building = gl.createProgram());
  job.shaders = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].map((type, i) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, job.sources[i]);
    gl.compileShader(sh);
    gl.attachShader(p, sh);
    return sh;
  });
  gl.linkProgram(p);
}

/** Checks a linked program and looks up its uniforms (arrays without "[0]"). */
function finish(gl, job) {
  const p = job.building;
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    job.shaders.forEach((sh, i) => {
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`${gl.getShaderInfoLog(sh)}\n${source(job.sources[i])}`);
    });
    throw new Error(gl.getProgramInfoLog(p));
  }
  for (const sh of job.shaders) gl.deleteShader(sh); // goes with the program
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const { name } = gl.getActiveUniform(p, i);
    job.prog.u[name.replace("[0]", "")] = gl.getUniformLocation(p, name);
  }
  job.prog.p = p;
}

export function createCompiler(gl) {
  const side = gl.getExtension("KHR_parallel_shader_compile");
  let waiting = [];
  let started = 0;
  return {
    /** A program to be: `p` and the uniform locations `u` are filled in once it's built. */
    program(vs, fs) {
      const prog = { p: null, u: {} };
      waiting.push({ prog, sources: [vs, fs] });
      return prog;
    },
    /** Moves the building along; true once every program is ready. Throws if one is broken. */
    step() {
      if (!waiting.length) return true;
      if (gl.isContextLost()) return false;
      if (side) {
        for (; started < waiting.length; started++) start(gl, waiting[started]);
        waiting = waiting.filter((job) => {
          if (!gl.getProgramParameter(job.building, side.COMPLETION_STATUS_KHR)) return true;
          finish(gl, job);
          return false;
        });
        started = waiting.length;
      } else {
        const batch = waiting.splice(0, isPhone ? 1 : waiting.length);
        for (const job of batch) start(gl, job);
        for (const job of batch) finish(gl, job);
      }
      return !waiting.length;
    },
  };
}
