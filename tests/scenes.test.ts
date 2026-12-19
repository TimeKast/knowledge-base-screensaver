import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_SCENE, parseScene, sceneForScreen } from "../web/src/protector/scenes";

test("parseScene accepts known scenes and falls back to the Mapa", () => {
  assert.equal(parseScene("ciudad"), "ciudad");
  assert.equal(parseScene(["tunel", "mapa"]), "tunel");
  assert.equal(parseScene("../etc"), DEFAULT_SCENE);
  assert.equal(parseScene(undefined), DEFAULT_SCENE);
});

test("three monitors read left to right as ciudad · mapa · tunel", () => {
  assert.deepEqual([0, 1, 2].map((i) => sceneForScreen(i, 3)), ["ciudad", "mapa", "tunel"]);
  assert.equal(sceneForScreen(0, 1), "mapa");
  assert.deepEqual([0, 1].map((i) => sceneForScreen(i, 2)), ["mapa", "tunel"]);
  assert.equal(sceneForScreen(3, 4), "ciudad");
});
