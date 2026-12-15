import type { Pose } from "../motion";
import type { Shown } from "./faces";
import { vrmExpressions, vrmGaze, vrmTurn } from "./rigs";

/** three.js and three-vrm (both MIT), from esm.sh, one copy of three. */
const THREE = "https://esm.sh/three@0.187.0";
const GLTF = "https://esm.sh/three@0.187.0/examples/jsm/loaders/GLTFLoader.js";
const THREE_VRM = "https://esm.sh/@pixiv/three-vrm@3.6.1?deps=three@0.187.0";

interface Vector {
  x: number;
  y: number;
  z: number;
  set: (x: number, y: number, z: number) => void;
}
interface Node {
  position: Vector;
  rotation: Vector;
  add: (node: Node) => void;
  getWorldPosition: (into: Vector) => Vector;
  updateMatrixWorld: (force: boolean) => void;
}
interface Camera extends Node {
  aspect: number;
  lookAt: (x: number, y: number, z: number) => void;
  updateProjectionMatrix: () => void;
}
interface Renderer {
  domElement: HTMLCanvasElement;
  setPixelRatio: (ratio: number) => void;
  setSize: (width: number, height: number) => void;
  render: (scene: Node, camera: Camera) => void;
  dispose: () => void;
}
interface Meta {
  metaVersion: string;
  name?: string;
  authors?: string[];
  licenseUrl?: string;
  allowRedistribution?: boolean;
  commercialUsage?: string;
  title?: string;
  author?: string;
  licenseName?: string;
}
interface Vrm {
  scene: Node;
  meta: Meta;
  humanoid: { getNormalizedBoneNode: (bone: string) => Node | null };
  expressionManager?: { setValue: (name: string, weight: number) => void };
  lookAt?: { target?: Node };
  update: (seconds: number) => void;
}
interface Three {
  WebGLRenderer: new (o: { antialias: boolean; alpha: boolean }) => Renderer;
  Scene: new () => Node;
  Object3D: new () => Node;
  Vector3: new () => Vector;
  AmbientLight: new (color: undefined, intensity: number) => Node;
  DirectionalLight: new (color: undefined, intensity: number) => Node;
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => Camera;
}
interface Loader {
  register: (plugin: (parser: unknown) => unknown) => void;
  loadAsync: (url: string) => Promise<{ scene: Node; userData: { vrm: Vrm } }>;
}
interface Libraries {
  three: Three;
  GLTFLoader: new () => Loader;
  VRMLoaderPlugin: new (parser: unknown) => unknown;
  VRMUtils: { removeUnnecessaryVertices: (scene: Node) => void; rotateVRM0: (vrm: Vrm) => void; deepDispose: (scene: Node) => void };
}

/** How far the arms come down from the model's T-pose (radians). */
const ARMS_DOWN = 1.25;

let libraries: Promise<Libraries> | null = null;

const load = (): Promise<Libraries> =>
  (libraries ??= Promise.all([import(/* @vite-ignore */ THREE), import(/* @vite-ignore */ GLTF), import(/* @vite-ignore */ THREE_VRM)]).then(
    ([three, gltf, vrm]: [Three, Pick<Libraries, "GLTFLoader">, Pick<Libraries, "VRMLoaderPlugin" | "VRMUtils">]) => ({ three, ...gltf, ...vrm }),
  ));

/** Who made a model and the terms it gives. */
export const termsOf = (m: Meta): string =>
  m.metaVersion === "0"
    ? [m.title, m.author && `by ${m.author}`, m.licenseName].filter(Boolean).join(" · ")
    : [
        m.name,
        m.authors?.length && `by ${m.authors.join(", ")}`,
        m.licenseUrl,
        m.allowRedistribution === undefined ? null : m.allowRedistribution ? "may be passed on" : "may not be passed on",
        m.commercialUsage && `commercial use: ${m.commercialUsage}`,
      ]
        .filter(Boolean)
        .join(" · ");

/** The VRM model at `url`, framed head and shoulders in `box`. */
export const openVrm = async (box: HTMLElement, url: string): Promise<Shown> => {
  const { three, GLTFLoader, VRMLoaderPlugin, VRMUtils } = await load();
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.rotateVRM0(vrm);

  const scene = new three.Scene();
  scene.add(vrm.scene);
  scene.add(new three.AmbientLight(undefined, 1.4));
  const light = new three.DirectionalLight(undefined, 2);
  light.position.set(0.4, 1, 1.5);
  scene.add(light);
  const target = new three.Object3D();
  scene.add(target);
  if (vrm.lookAt) vrm.lookAt.target = target;

  vrm.scene.updateMatrixWorld(true);
  const bone = (name: string) => vrm.humanoid.getNormalizedBoneNode(name);
  const head = bone("head");
  const eyes = (head?.getWorldPosition(new three.Vector3()).y ?? 1.4) + 0.06;
  const camera = new three.PerspectiveCamera(20, 1, 0.1, 20);
  camera.position.set(0, eyes - 0.08, 1.7);
  camera.lookAt(0, eyes - 0.14, 0);

  const renderer = new three.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  box.appendChild(renderer.domElement);
  const fit = () => {
    renderer.setSize(box.clientWidth, box.clientHeight);
    camera.aspect = box.clientWidth / Math.max(box.clientHeight, 1);
    camera.updateProjectionMatrix();
  };
  const sized = new ResizeObserver(fit);
  sized.observe(box);
  fit();

  bone("leftUpperArm")?.rotation.set(0, 0, -ARMS_DOWN);
  bone("rightUpperArm")?.rotation.set(0, 0, ARMS_DOWN);
  const neck = bone("neck");
  const chest = bone("upperChest") ?? bone("chest");
  return {
    terms: termsOf(vrm.meta),
    show: (pose: Pose, dt: number) => {
      neck?.rotation.set(...vrmTurn(pose, 0.4));
      head?.rotation.set(...vrmTurn(pose, 0.6));
      chest?.rotation.set((0.8 * pose.breath * Math.PI) / 180, 0, 0);
      for (const [name, weight] of Object.entries(vrmExpressions(pose))) vrm.expressionManager?.setValue(name, weight);
      const [x, y] = vrmGaze(pose);
      target.position.set(camera.position.x + x, camera.position.y + y, camera.position.z);
      vrm.update(dt / 1000);
      renderer.render(scene, camera);
    },
    dispose: () => {
      sized.disconnect();
      VRMUtils.deepDispose(vrm.scene);
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
};
