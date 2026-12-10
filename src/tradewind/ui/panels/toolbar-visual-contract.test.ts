import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const toolbar = fs.readFileSync('src/tradewind/ui/panels/Toolbar.tsx', 'utf8');
const styles = fs.readFileSync('src/styles/components/tradewind.css', 'utf8');

test('信风顶部用圆角直接操作，工作区和无人值守入口用对角切线', () => {
  assert.match(toolbar, /className="tw-toolbar__workspace-btn work-control"/);
  assert.match(toolbar, /tw-toolbar__workspace-btn-icon[^>]*>↗</);
  assert.match(toolbar, /tw-toolbar__btn--auto work-control[^>]*aria-expanded=\{profileVisible\}/s);
  assert.match(styles, /\.tw-toolbar__btn, \.tw-toolbar__workspace-btn\s*\{[^}]*border-radius:\s*var\(--border-radius-md\)/s);
  assert.match(styles, /:is\(\.tw-toolbar__workspace-btn, \.tw-toolbar__btn--auto\)\s*\{[^}]*mask-composite:\s*intersect/s);
  assert.match(styles, /\.tw-toolbar__btn--stop\s*\{[^}]*--tw-action-fill:\s*var\(--color-danger\)/s);
});
