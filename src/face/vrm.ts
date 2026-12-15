import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import { AmbientLight, DirectionalLight, Object3D, PerspectiveCamera, Scene, TextureLoader, Vector3, WebGLRenderer } from "three";
import { GLTFLoader, type GLTFParser } from "three/addons/loaders/GLTFLoader.js";
import { expressions, gaze, termsOf, turn, type Shown } from "./model";

/** How far the arms come down from a model's T-pose (radians). */
const ARMS_DOWN = 1.25;

/** A model's pictures are read through an image, as Desk's pages allow,
 *  never fetched. */
const picturesAsImages = (parser: GLTFParser) => {
  parser.textureLoader = new TextureLoader(parser.options.manager);
  return { name: "desk-pictures-as-images" };
};

/** The VRM model in `bytes` (a `.vrm` file's), framed head and shoulders
 *  in `box`. */
export const openVrm = async (box: HTMLElement, bytes: ArrayBuffer): Promise<Shown> => {
  const loader = new GLTFLoader();
  loader.register(picturesAsImages);
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(bytes, "");
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error("That file isn't a VRM model.");
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.rotateVRM0(vrm);

  const scene = new Scene();
  scene.add(vrm.scene);
  scene.add(new AmbientLight(undefined, 1.4));
  const light = new DirectionalLight(undefined, 2);
  light.position.set(0.4, 1, 1.5);
  scene.add(light);
  const target = new Object3D();
  scene.add(target);
  if (vrm.lookAt) vrm.lookAt.target = target;

  vrm.scene.updateMatrixWorld(true);
  const bone = (name: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(name);
  const head = bone("head");
  const eyes = (head?.getWorldPosition(new Vector3()).y ?? 1.4) + 0.06;
  const camera = new PerspectiveCamera(20, 1, 0.1, 20);
  camera.position.set(0, eyes - 0.08, 1.7);
  camera.lookAt(0, eyes - 0.14, 0);
  bone("leftUpperArm")?.rotation.set(0, 0, -ARMS_DOWN);
  bone("rightUpperArm")?.rotation.set(0, 0, ARMS_DOWN);
  const neck = bone("neck");
  const chest = bone("upperChest") ?? bone("chest");

  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  box.appendChild(renderer.domElement);
  const fit = () => {
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(box.clientWidth, box.clientHeight);
    camera.aspect = box.clientWidth / Math.max(box.clientHeight, 1);
    camera.updateProjectionMatrix();
  };
  const sized = new ResizeObserver(fit);
  sized.observe(box);
  const display = new AbortController();
  const watchDisplay = () =>
    matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener(
      "change",
      () => {
        fit();
        watchDisplay();
      },
      { once: true, signal: display.signal },
    );
  watchDisplay();
  fit();

  return {
    terms: termsOf(vrm.meta),
    show: (pose, dt) => {
      neck?.rotation.set(...turn(pose, 0.4));
      head?.rotation.set(...turn(pose, 0.6));
      chest?.rotation.set((0.8 * pose.breath * Math.PI) / 180, 0, 0);
      for (const [name, weight] of Object.entries(expressions(pose))) vrm.expressionManager?.setValue(name, weight);
      const [x, y] = gaze(pose);
      target.position.set(camera.position.x + x, camera.position.y + y, camera.position.z);
      vrm.update(dt / 1000);
      renderer.render(scene, camera);
    },
    dispose: () => {
      sized.disconnect();
      display.abort();
      VRMUtils.deepDispose(vrm.scene);
      renderer.forceContextLoss();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
};
