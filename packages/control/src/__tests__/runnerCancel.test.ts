import { test } from "node:test";
import assert from "node:assert/strict";
import { Runner } from "../runner/runner.js";
import type { Store } from "../store/mongo.js";
import { FakeCollection } from "./fakeMongo.js";

function runnerFor(runs: FakeCollection, onFinished: (seq: number) => void) {
  return new Runner({ runs } as unknown as Store, {
    e2eDir: "/tmp",
    artifactsDir: "/tmp",
    retentionRuns: 10,
    onRunFinished: (run) => onFinished(run.seq),
  });
}

function queued(seq: number) {
  return {
    seq,
    env: "local",
    suite: "smoke",
    status: "queued",
    createdAt: new Date(),
  };
}

test("queued cancellation is atomic, terminal, and finalizes exactly once under repeated calls", async () => {
  const runs = new FakeCollection();
  await runs.insertOne(queued(1));
  const finished: number[] = [];
  const runner = runnerFor(runs, (seq) => finished.push(seq));
  const results = await Promise.all([runner.stop(1), runner.stop(1)]);
  assert.deepEqual(results.sort(), [false, true]);
  const cancelled = await runs.findOne({ seq: 1 });
  assert.equal(cancelled?.status, "stopped");
  assert.ok(cancelled?.finishedAt instanceof Date);
  assert.deepEqual(finished, [1]);
  assert.equal(await runner.stop(1), false);
  assert.equal(await runner.stop(404), false);
  const claimed = await (
    runner as unknown as { claimAndRun(): Promise<boolean> }
  ).claimAndRun();
  assert.equal(claimed, false);
  assert.deepEqual(finished, [1]);
});

test("stopping an active run retains its process-path behavior and does not finalize early", async () => {
  const runs = new FakeCollection();
  await runs.insertOne({ ...queued(2), status: "running" });
  const finished: number[] = [];
  const runner = runnerFor(runs, (seq) => finished.push(seq));
  const active = { runId: "2", child: null, stopping: false, lockKey: null };
  (runner as unknown as { active: Map<number, typeof active> }).active.set(
    2,
    active,
  );
  assert.equal(await runner.stop(2), true);
  assert.equal(active.stopping, true);
  assert.equal((await runs.findOne({ seq: 2 }))?.status, "running");
  assert.deepEqual(finished, []);
});

class PausedClaimCollection extends FakeCollection {
  private resolveStarted!: () => void;
  private resolveRelease!: () => void;
  readonly started = new Promise<void>((resolve) => {
    this.resolveStarted = resolve;
  });
  private readonly released = new Promise<void>((resolve) => {
    this.resolveRelease = resolve;
  });
  release(): void {
    this.resolveRelease();
  }
  override async findOneAndUpdate(
    ...args: Parameters<FakeCollection["findOneAndUpdate"]>
  ) {
    const doc = await super.findOneAndUpdate(...args);
    if (doc && args[0]._id && args[0].status === "queued") {
      this.resolveStarted();
      await this.released;
    }
    return doc;
  }
}

test("queued cancellation losing the Mongo claim race waits for local registration and stops the active run", async () => {
  const runs = new PausedClaimCollection();
  await runs.insertOne(queued(3));
  const finished: number[] = [];
  const runner = runnerFor(runs, (seq) => finished.push(seq));
  const internal = runner as unknown as {
    claimAndRun(): Promise<boolean>;
    executeRun(): Promise<void>;
    active: Map<number, { stopping: boolean }>;
  };
  // No browser/process is launched; pause exactly between Mongo claim and
  // registration in the local pool, where cancellation used to be lost.
  internal.executeRun = async () => {};
  const claim = internal.claimAndRun();
  await runs.started;
  let stopSettled = false;
  const stop = runner.stop(3).then((result) => {
    stopSettled = true;
    return result;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(stopSettled, false);
  runs.release();
  assert.equal(await claim, true);
  assert.equal(await stop, true);
  assert.equal(internal.active.get(3)?.stopping, true);
  assert.equal((await runs.findOne({ seq: 3 }))?.status, "running");
  assert.deepEqual(finished, []);
});
