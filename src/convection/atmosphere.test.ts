import assert from 'node:assert/strict';
import test from 'node:test';
import { convectionAtmosphereY, CONVECTION_ATMOSPHERE } from './atmosphere';

test('选定对流斜切参数保持直线段、中央留白和十四条轨迹顺序', () => {
  assert.equal(CONVECTION_ATMOSPHERE.shear, .85);
  assert.equal(CONVECTION_ATMOSPHERE.cutWidth, .2);
  assert.equal(CONVECTION_ATMOSPHERE.intensity, 1.6);
  for (let route = 0; route < 14; route++) {
    assert.equal(convectionAtmosphereY(route, 0), convectionAtmosphereY(route, .1));
    assert.ok(Math.abs(convectionAtmosphereY(route, .9) - convectionAtmosphereY(route, 1)) < 1e-12);
    if (route < 7) assert.ok(convectionAtmosphereY(route, 1) < convectionAtmosphereY(route, 0));
    else assert.ok(convectionAtmosphereY(route, 1) > convectionAtmosphereY(route, 0));
    if (route === 0) continue;
    for (let i = 0; i <= 100; i++) {
      const x = i / 100;
      assert.ok(convectionAtmosphereY(route, x) - convectionAtmosphereY(route - 1, x) > .04);
    }
  }
});
