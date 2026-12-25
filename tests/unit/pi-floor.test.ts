import assert from "node:assert/strict";
import { test } from "node:test";
import { importSource } from "../support/source.ts";

const { supportsPi } = await importSource<typeof import("../../src/pi.ts")>("pi.ts");

test("PI-2 PI-22: rosetta runs on Pi 1.11.0 and later and not on Pi 1.10.x, whose tools strip a leading @ and Unicode spaces (oracle: Pi CHANGELOG, [1.11.0] Fixed)", () => {
  for (const version of ["1.11.0", "1.11.3", "1.12.0", "2.0.0"])
    assert.equal(supportsPi(version), true, version);
  for (const version of ["1.10.9", "1.2.0", "0.99.0", "0.0.0", ""])
    assert.equal(supportsPi(version), false, version);
});
