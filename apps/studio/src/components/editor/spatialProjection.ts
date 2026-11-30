export type SpatialView = { yaw: number; pitch: number };
export type Vector3 = readonly [number, number, number];

export function createSpatialProjection({ yaw, pitch }: SpatialView) {
  const yawRadians = yaw * Math.PI / 180;
  const pitchRadians = pitch * Math.PI / 180;
  const yawCosine = Math.cos(yawRadians);
  const yawSine = Math.sin(yawRadians);
  const pitchCosine = Math.cos(pitchRadians);
  const pitchSine = Math.sin(pitchRadians);

  return ([x, y, z]: Vector3) => {
    const rotatedZ = z * yawCosine - x * yawSine;
    return {
      x: x * yawCosine + z * yawSine,
      y: -rotatedZ * pitchSine - y * pitchCosine,
      depth: y * pitchSine - rotatedZ * pitchCosine,
    };
  };
}
