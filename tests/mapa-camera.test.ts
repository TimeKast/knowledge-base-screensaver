import assert from "node:assert/strict";
import test from "node:test";

import { clampStep, cloudBounds, ease, positionAt, targetAt, topCommunityCentroids } from "../web/src/protector/mapa-camera";

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("cloudBounds returns centroid and robust radius", () => {
  const points = [
    { x: -10, y: 0, z: 0 },
    { x: 10, y: 0, z: 0 },
    { x: 0, y: 10, z: 0 },
    { x: 0, y: -10, z: 0 },
  ];
  const bounds = cloudBounds(points, 1);
  assert.ok(bounds);
  near(bounds.center.x, 0);
  near(bounds.radius, 10);
  assert.equal(cloudBounds([]), null);
});

test("topCommunityCentroids orders by population", () => {
  const items = [
    { x: 0, y: 0, z: 0, community: 1 },
    { x: 2, y: 0, z: 0, community: 1 },
    { x: 100, y: 0, z: 0, community: 2 },
  ];
  const [first, second] = topCommunityCentroids(items, 5);
  near(first.x, 1);
  near(second.x, 100);
});

test("ease is monotonic with fixed endpoints", () => {
  near(ease(0), 0);
  near(ease(1), 1);
  let previous = 0;
  for (let i = 1; i <= 20; i += 1) {
    const value = ease(i / 20);
    assert.ok(value >= previous);
    previous = value;
  }
});

test("positionAt is a closed loop", () => {
  const bounds = { center: { x: 5, y: 6, z: 7 }, radius: 400 };
  const a = positionAt(0, bounds, 140);
  const b = positionAt(140, bounds, 140);
  near(a.x, b.x);
  near(a.y, b.y);
  near(a.z, b.z);
});

test("positionAt stays inside the cloud and moves slowly", () => {
  const bounds = { center: { x: 0, y: 0, z: 0 }, radius: 500 };
  let previous = positionAt(0, bounds, 140);
  let maxSpeed = 0;
  for (let t = 0.1; t <= 140; t += 0.1) {
    const next = positionAt(t, bounds, 140);
    assert.ok(Math.hypot(next.x, next.y, next.z) < bounds.radius * 0.8);
    maxSpeed = Math.max(maxSpeed, Math.hypot(next.x - previous.x, next.y - previous.y, next.z - previous.z) / 0.1);
    previous = next;
  }
  assert.ok(maxSpeed < 60, `speed ${maxSpeed}`);
});

test("targetAt dwells on centroids then glides cyclically", () => {
  const centroids = [
    { x: 0, y: 0, z: 0 },
    { x: 100, y: 0, z: 0 },
    { x: 100, y: 100, z: 0 },
  ];
  const fallback = { x: 9, y: 9, z: 9 };
  near(targetAt(1, centroids, 30, fallback).x, 0);
  near(targetAt(10 + 1, centroids, 30, fallback).x, 100);
  const mid = targetAt(10 * 0.7 + 10 * 0.0, centroids, 30, fallback);
  assert.ok(mid.x > 0 && mid.x < 100);
  near(targetAt(30, centroids, 30, fallback).x, 0);
  assert.deepEqual(targetAt(5, [], 30, fallback), fallback);
});

test("clampStep limits the step length", () => {
  const out = clampStep({ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, 0.5, 10);
  near(out.x, 5);
  const reached = clampStep({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 0.5, 10);
  near(reached.x, 1);
});
