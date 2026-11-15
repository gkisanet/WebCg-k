/** Explicit adapter for the saved presentation-v7-opening document.
 * No generic HTML rewriting and no account/publication mutation. Its embedded
 * Three.js bundle, geometry, shaders, typography and motion remain unchanged. */
import { htmlDocumentSchema } from "@webcg/contracts";

export function prepareTitleMotion(input: unknown) {
  const document = htmlDocumentSchema.parse(input);
  if (document.revision !== "presentation-v7-opening" || document.renderProfile)
    throw Error(
      "This adapter requires the unmodified presentation-v7-opening export",
    );
  const replace = (from: string, to: string) => {
    if (document.js.split(from).length !== 2)
      throw Error(`Unexpected title source: ${from}`);
    document.js = document.js.replace(from, to);
  };
  replace(
    "function createKbsIdent({root,anime,reduced,onNext,onState})",
    "function createKbsIdent({root,anime,reduced,onNext,onState,ctx})",
  );
  replace(
    "createKbsIdent({root,anime,reduced,onNext:",
    "createKbsIdent({root,anime,reduced,ctx,onNext:",
  );
  replace("draw();raf=requestAnimationFrame(tick);", "draw();");
  replace(
    "playing=true;last=0;if(!raf)raf=requestAnimationFrame(tick);",
    "playing=true;last=0;",
  );
  replace(
    " function dispose(){hide();surface.removeEventListener",
    " function dispose(){ctx.setRenderLoop(null);hide();surface.removeEventListener",
  );
  replace(
    " return{show,hide,advance,pause,toggle,seek,dispose,get active()",
    ` ctx.setRenderLoop(now=>{if(active&&playing)tick(now);else if(active&&world)draw();});
 return{async warmup(signal){
 ensureWorld();if(error)throw Error(error);draw();
 const gl=canvas.getContext('webgl2');if(!gl)throw Error('WebGL2 unavailable');
 const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(!fence)throw Error('WebGL fence unavailable');
 gl.flush();
 try{while(true){signal.throwIfAborted();const state=gl.clientWaitSync(fence,0,0);if(state===gl.ALREADY_SIGNALED||state===gl.CONDITION_SATISFIED)break;if(state===gl.WAIT_FAILED||gl.isContextLost())throw Error('WebGL warmup failed');await new Promise(r=>setTimeout(r,10));}}
 finally{gl.deleteSync(fence);}
 },show,hide,advance,pause,toggle,seek,dispose,get active()`,
  );
  replace(
    "  async prepare(s){serial++;",
    "  async warmup({signal}){await deck.ident.warmup(signal);},\n  async prepare(s){serial++;",
  );
  // Managed host draws after lifecycle hooks; avoid issuing duplicate GPU work.
  replace("draw();run();onState();}", "run();onState();}");
  replace(
    "elapsed=Math.max(0,Number(time)||0);draw();onState();}",
    "elapsed=Math.max(0,Number(time)||0);onState();}",
  );
  document.renderProfile = "webgl-managed";
  document.revision = "presentation-v7-opening-managed";
  return document;
}
