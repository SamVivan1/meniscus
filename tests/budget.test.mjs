import assert from 'node:assert/strict';
import test from 'node:test';

import { Budget } from '../src/extension/budget.js';

const FRAME = 1 / 60;

test('single dropped frame does not escalate state', () => {
	const budget = new Budget();

	assert.equal(budget.sample(0.08), 'full');
	assert.equal(budget.sample(FRAME), 'full');
	assert.equal(budget.allowRipples(), true);
	assert.equal(budget.allowWaterfall(), true);
	assert.equal(budget.frugalMotion(), false);
});

test('sustained slow frames escalate from full to pressured to heavy', () => {
	const budget = new Budget();

	for (let i = 0; i < 20; i++) {
		budget.sample(0.032);
	}

	assert.equal(budget.state, 'pressured');
	assert.equal(budget.allowRipples(), false);
	assert.equal(budget.allowWaterfall(), false);
	assert.equal(budget.frugalMotion(), true);
	assert.equal(budget.quality(), 1);

	for (let i = 0; i < 20; i++) {
		budget.sample(0.06);
	}

	assert.equal(budget.state, 'heavy');
	assert.equal(budget.quality(), 0);
});

test('de-escalation uses hysteresis and recovers back to full', () => {
	const budget = new Budget();

	for (let i = 0; i < 20; i++) {
		budget.sample(0.06);
	}

	assert.equal(budget.state, 'heavy');

	for (let i = 0; i < 10; i++) {
		budget.sample(FRAME);
	}

	assert.equal(budget.state, 'heavy');

	for (let i = 0; i < 100; i++) {
		budget.sample(FRAME);
	}

	assert.equal(budget.state, 'pressured');

	for (let i = 0; i < 110; i++) {
		budget.sample(FRAME);
	}

	assert.equal(budget.state, 'full');
});

test('cooldown steps down after idle pause', () => {
	const budget = new Budget();

	for (let i = 0; i < 20; i++) {
		budget.sample(0.06);
	}

	assert.equal(budget.state, 'heavy');
	assert.equal(budget.coolDown(1000), 'heavy');
	assert.equal(budget.coolDown(3000), 'pressured');
	assert.equal(budget.coolDown(3000), 'full');
});

test('damping rises smoothly toward critically damped under load', () => {
	const budget = new Budget();

	assert.equal(budget.damping(0.5), 0.5);

	for (let i = 0; i < 20; i++) {
		budget.sample(0.032);
	}

	assert.ok(budget.damping(0.5) > 0.8 && budget.damping(0.5) < 1);

	for (let i = 0; i < 20; i++) {
		budget.sample(0.06);
	}

	assert.equal(budget.damping(0.5), 1);
});

test('disabled budget stays at full quality and ignores outliers', () => {
	const budget = new Budget();

	budget.enabled = false;

	for (let i = 0; i < 30; i++) {
		budget.sample(0.1);
	}

	assert.equal(budget.state, 'full');
	assert.equal(budget.quality(), 1);
	assert.equal(budget.allowRipples(), true);

	budget.enabled = true;
	budget.sample(5);
	budget.sample(0);
	budget.sample(-1);
	assert.equal(budget.state, 'full');
});
