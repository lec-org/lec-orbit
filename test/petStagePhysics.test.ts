import { beforeEach, expect, test } from 'bun:test';
import { PetStagePhysics } from '../example-extensions/desktop-pet/animation/petStagePhysics';

let pet: PetStagePhysics;
beforeEach(() => {
  pet = new PetStagePhysics();
  pet.init(1000, 0.5);
  pet.step(0, 0, 400);
});

test('nearby gaze, startRoamNow walk/run, arrival and rest', () => {
  expect(pet.facing).toBe(-1);
  expect(pet.nextRoamAt).toBeWithin(4000, 10501);
  pet.startRoamNow(false);
  expect(pet.mode).toBe('walking');
  const target = pet.roamTargetX;
  pet.step(0.1, 12100);
  expect(Math.abs(pet.x - 500)).toBeCloseTo(7.6);
  expect(pet.walkPhase).toBeCloseTo(0.92);
  for (let i = 1; i <= 600 && pet.mode === 'walking'; i++) pet.step(1 / 60, 12100 + i * 1000 / 60);
  expect(pet.x).toBe(target);
  expect(['idle', 'sitting']).toContain(pet.mode);
  expect(pet.nextRoamAt).toBeGreaterThan(16100);
});

test('running mode moves faster and toggles sitting posture cleanly', () => {
  pet.startRoamNow(true);
  expect(pet.mode).toBe('running');
  pet.step(0.1, 100);
  expect(Math.abs(pet.x - 500)).toBeCloseTo(13.2);

  pet.toggleSit();
  expect(pet.mode).toBe('sitting');
  // Manual sit stays seated even past roam timer
  pet.step(1, 30000);
  expect(pet.mode).toBe('sitting');

  pet.toggleSit();
  expect(pet.mode).toBe('idle');
});

test('busy and disabled interrupt walking', () => {
  pet.startRoamNow(false);
  pet.setBusy(true);
  pet.step(1, 30000);
  expect(pet.mode).toBe('idle');
  pet.setBusy(false);
  pet.startRoamNow(false);
  expect(pet.mode).toBe('walking');
  pet.setRoamEnabled(false);
  pet.step(1, 60000);
  expect(pet.mode).toBe('idle');
  expect(pet.x).toBe(500);
});

test('drag with offset, inertia, landing and squash recovery', () => {
  pet.startDrag(510, 300);
  pet.moveDrag(610, 200, 1);
  pet.step(1, 0);
  expect([pet.mode, pet.x, pet.y]).toEqual(['dragging', 600, 100]);
  pet.endDrag();
  expect(pet.mode).toBe('falling');
  pet.step(0.1, 100);
  expect(pet.x).toBeGreaterThan(600);
  expect(pet.y).toBeCloseTo(82);
  for (let i = 1; i <= 20 && pet.mode === 'falling'; i++) pet.step(1 / 60, 100 + i * 17);
  expect([pet.mode, pet.y, pet.landTimer]).toEqual(['idle', 0, 0.22]);
  pet.step(0.3, 700);
  expect(pet.landTimer).toBe(0);
});

test('jump arc returns to floor', () => {
  pet.triggerJump();
  pet.step(0, 0);
  expect(pet.mode).toBe('jumping');
  for (let i = 0; i < 12; i++) pet.step(1 / 60, i * 17);
  expect(pet.y).toBeGreaterThan(30);
  for (let i = 12; i < 30; i++) pet.step(1 / 60, i * 17);
  expect([pet.mode, pet.y, pet.vy]).toEqual(['idle', 0, 0]);
});

test('resize, edges and floor release', () => {
  pet.setStageWidth(800);
  expect(pet.x).toBe(400);
  pet.startDrag(400, 300);
  pet.moveDrag(-100, -200);
  expect([pet.x, pet.y]).toEqual([56, 228]);
  pet.moveDrag(2000, 500);
  pet.step(1, 0);
  pet.endDrag();
  expect([pet.x, pet.y, pet.mode]).toEqual([744, 0, 'idle']);
});

test('fling rebounds, lands dizzy once and recovers', () => {
  pet.startDrag(500, 300);
  pet.moveDrag(940, 150, 0.016);
  expect([pet.vx, pet.vy]).toEqual([760, 680]);
  pet.endDrag();
  pet.step(0.01, 10);
  expect(pet.vx).toBeCloseTo(-760 * 0.52);
  for (let i = 2; i < 100 && !pet.justBecameDizzy; i++) pet.step(0.01, i * 10);
  expect([pet.mode, pet.landTimer, pet.dizzyTimer]).toEqual(['dizzy', 0.28, 2.2]);
  pet.step(1, 2000);
  expect(pet.justBecameDizzy).toBe(false);
  pet.step(1.3, 3300);
  expect([pet.mode, pet.dizzyTimer]).toEqual(['idle', 0]);
});

test('long sit naps only during quiet time and interactions wake it', () => {
  pet.toggleSit();
  pet.setBusy(true);
  pet.step(30, 30000);
  pet.setBusy(false);
  pet.step(27, 57000);
  expect(pet.mode).toBe('sitting');
  pet.step(1, 58000);
  expect(pet.mode).toBe('sleeping');
  pet.toggleSleep();
  expect(pet.mode).toBe('idle');
  pet.toggleSleep();
  pet.wakeUp();
  expect(pet.mode).toBe('idle');
  pet.toggleSleep();
  pet.startRoamNow(true);
  expect(pet.mode).toBe('running');
});

test('soft drop stays clear, high vertical drop causes dizziness', () => {
  for (const height of [24, 180]) {
    pet.startDrag(500, 300);
    pet.moveDrag(500, 300 - height);
    pet.step(1, 0);
    pet.endDrag();
    for (let i = 1; pet.mode === 'falling' && i < 90; i++) pet.step(1 / 60, i * 17);
    expect(pet.mode).toBe(height === 24 ? 'idle' : 'dizzy');
  }
});

test('floor-level horizontal flick travels before a hard landing', () => {
  pet.startDrag(500, 300);
  pet.moveDrag(550, 300, 1 / 60);
  pet.endDrag();
  pet.step(1 / 60, 17);
  expect(pet.y).toBeGreaterThan(0);
  for (let i = 2; i <= 30 && pet.mode === 'falling'; i++) pet.step(1 / 60, i * 17);
  expect(pet.x).toBeGreaterThan(650);
  expect(pet.mode).toBe('dizzy');
});

test('小程序方向键移动在两侧操作区内停止，拖动优先', () => {
  const stage = new PetStagePhysics(42, 7);
  stage.init(132, .5);
  stage.walkToEdge(1);
  stage.step(1, 1000);
  expect(stage.x).toBe(90);
  stage.walkToEdge(-1);
  stage.step(1, 2000);
  expect(stage.x).toBe(42);
  stage.startDrag(42, 20);
  stage.walkToEdge(1);
  expect(stage.mode).toBe('dragging');
});
