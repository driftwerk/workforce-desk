import type { Pose } from "../motion";
import type { Shown } from "./faces";
import { live2dParameters } from "./rigs";

/** Live2D's Cubism Core (Live2D's own licence: fetched from Live2D, never
 *  part of Desk), PixiJS 6 and pixi-live2d-display (both MIT). */
const SCRIPTS = [
  "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js",
  "https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js",
  "https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js",
];

export const LIVE2D_CREDIT = "This content uses sample data owned and copyrighted by Live2D Inc.";

interface Model {
  width: number;
  height: number;
  x: number;
  y: number;
  scale: { set: (s: number) => void };
  anchor: { set: (x: number, y: number) => void };
  update: (dt: number) => void;
  internalModel: {
    coreModel: { setParameterValueById: (id: string, value: number) => void };
    on: (event: "beforeModelUpdate", f: () => void) => void;
  };
}
interface App {
  view: HTMLCanvasElement;
  stage: { addChild: (m: Model) => void };
  renderer: { resize: (w: number, h: number) => void };
  render: () => void;
  destroy: (removeView: boolean, o: { children: boolean }) => void;
}
interface Pixi {
  Application: new (o: Record<string, unknown>) => App;
  live2d: { Live2DModel: { from: (url: string, o: Record<string, unknown>) => Promise<Model> } };
}

const script = (src: string): Promise<void> =>
  new Promise((done, fail) => {
    const tag = document.createElement("script");
    tag.src = src;
    tag.onload = () => done();
    tag.onerror = () => fail(new Error(`Couldn't fetch ${src}`));
    document.head.appendChild(tag);
  });

let libraries: Promise<Pixi> | null = null;

const load = (): Promise<Pixi> =>
  (libraries ??= SCRIPTS.reduce((before, src) => before.then(() => script(src)), Promise.resolve()).then(
    () => (window as unknown as { PIXI: Pixi }).PIXI,
  ));

/** The Live2D model at `url` (its .model3.json), framed head and shoulders
 *  in `box`, drawn `lift` of it higher; its own idle motions move its body, the pose its face. */
export const openLive2d = async (box: HTMLElement, url: string, lift: number): Promise<Shown> => {
  const pixi = await load();
  const app = new pixi.Application({ backgroundAlpha: 0, antialias: true, autoStart: false, autoDensity: true, resolution: window.devicePixelRatio });
  box.appendChild(app.view);
  const model = await pixi.live2d.Live2DModel.from(url, { autoInteract: false, autoUpdate: false });
  app.stage.addChild(model);
  const tall = model.height;
  const wide = model.width;
  const fit = () => {
    const w = box.clientWidth;
    const h = box.clientHeight;
    app.renderer.resize(w, h);
    model.scale.set(Math.max((4.2 * h) / tall, (2 * w) / wide));
    model.anchor.set(0.5, 0);
    model.x = w / 2;
    model.y = -lift * h;
  };
  const sized = new ResizeObserver(fit);
  sized.observe(box);
  fit();
  let parameters: Record<string, number> = {};
  model.internalModel.on("beforeModelUpdate", () => {
    for (const [id, value] of Object.entries(parameters)) model.internalModel.coreModel.setParameterValueById(id, value);
  });
  return {
    terms: LIVE2D_CREDIT,
    show: (pose: Pose, dt: number) => {
      parameters = live2dParameters(pose);
      model.update(dt);
      app.render();
    },
    dispose: () => {
      sized.disconnect();
      app.destroy(true, { children: true });
    },
  };
};
