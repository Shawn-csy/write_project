import { useEffect, useRef } from "react";
import { createSpatialProjection, type SpatialView, type Vector3 } from "./spatialProjection";

interface Face {
  vertices: Vector3[];
  normal: Vector3;
  color: string;
}

function unit([x, y, z]: Vector3): Vector3 {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
}

function cross([ax, ay, az]: Vector3, [bx, by, bz]: Vector3): Vector3 {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

function dot([ax, ay, az]: Vector3, [bx, by, bz]: Vector3) {
  return ax * bx + ay * by + az * bz;
}

function buildListener() {
  const faces: Face[] = [];
  const light = unit([-0.4, 0.75, 0.5]);

  function ellipsoid(center: Vector3, size: Vector3, color: Vector3, axis: Vector3 = [0, 1, 0]) {
    const side = unit(cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
    const forward = cross(side, axis);
    const orient = ([x, y, z]: Vector3): Vector3 => [
      x * side[0] + y * axis[0] + z * forward[0],
      x * side[1] + y * axis[1] + z * forward[1],
      x * side[2] + y * axis[2] + z * forward[2],
    ];
    const sides = 10;
    const rings = 6;

    function spherePoint(longitude: number, latitude: number): Vector3 {
      return [Math.cos(latitude) * Math.cos(longitude), Math.sin(latitude), Math.cos(latitude) * Math.sin(longitude)];
    }

    for (let row = 0; row < rings; row++) {
      const bottom = (row / rings - 0.5) * Math.PI;
      const top = ((row + 1) / rings - 0.5) * Math.PI;
      for (let column = 0; column < sides; column++) {
        const start = column * 2 * Math.PI / sides;
        const end = (column + 1) * 2 * Math.PI / sides;
        const midpoint = spherePoint((start + end) / 2, (bottom + top) / 2);
        const normal = unit(orient([midpoint[0] / size[0], midpoint[1] / size[1], midpoint[2] / size[2]]));
        const shade = 0.66 + Math.max(0, dot(normal, light)) * 0.34;
        const corners = [
          spherePoint(start, bottom), spherePoint(end, bottom), spherePoint(end, top), spherePoint(start, top),
        ];
        const vertices = corners.map(([x, y, z]) => {
          const world = orient([x * size[0], y * size[1], z * size[2]]);
          return [center[0] + world[0], center[1] + world[1], center[2] + world[2]] as const;
        });
        faces.push({
          vertices,
          normal,
          color: `rgb(${color.map((channel) => Math.round(channel * shade)).join(" ")})`,
        });
      }
    }
  }

  function limb(from: Vector3, to: Vector3, width: number, color: Vector3) {
    const offset: Vector3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const center: Vector3 = [from[0] + offset[0] / 2, from[1] + offset[1] / 2, from[2] + offset[2] / 2];
    ellipsoid(center, [width, Math.hypot(...offset) / 2 + width * 0.5, width], color, unit(offset));
  }

  const skin: Vector3 = [240, 181, 135];
  const shirt: Vector3 = [86, 185, 169];
  const pants: Vector3 = [72, 110, 157];
  const shoe: Vector3 = [214, 157, 98];
  const stool: Vector3 = [135, 149, 169];

  ellipsoid([0, 0, 0], [0.33, 0.36, 0.295], skin);
  ellipsoid([0, 0.172, -0.058], [0.333, 0.218, 0.277], [81, 53, 55]);
  ellipsoid([0, -0.048, 0.287], [0.064, 0.073, 0.077], [246, 189, 142]);
  ellipsoid([0, -0.265, 0], [0.097, 0.14, 0.095], skin);
  ellipsoid([0, -0.59, -0.015], [0.285, 0.365, 0.18], shirt);
  ellipsoid([0, -0.87, 0.035], [0.265, 0.135, 0.185], pants);
  ellipsoid([0, -0.985, -0.045], [0.35, 0.075, 0.29], stool);

  for (const sign of [-1, 1]) {
    const x = (value: number) => sign * value;
    ellipsoid([x(0.318), 0, 0], [0.06, 0.095, 0.073], skin);
    ellipsoid([x(0.121), 0.043, 0.27], [0.037, 0.034, 0.034], [71, 46, 54]);
    limb([x(0.22), -0.42, 0], [x(0.268), -0.745, 0.125], 0.083, shirt);
    limb([x(0.268), -0.745, 0.125], [x(0.17), -0.79, 0.42], 0.066, skin);
    limb([x(0.14), -0.86, 0.065], [x(0.16), -0.92, 0.53], 0.117, pants);
    limb([x(0.16), -0.92, 0.53], [x(0.16), -1.29, 0.55], 0.09, pants);
    ellipsoid([x(0.16), -1.325, 0.63], [0.103, 0.071, 0.17], shoe);
    for (const z of [-0.21, 0.16]) {
      limb([x(0.23), -1.01, z], [x(0.28), -1.355, z * 1.22], 0.038, stool);
    }
  }
  return faces;
}

const listenerFaces = buildListener();
const canvasSize = 64;
// Model height zero is the center of the left and right ears.
const earCenter = { x: canvasSize / 2, y: 19 };
export const seatedListenerAlignment = `translate(-50%, -${earCenter.y / canvasSize * 100}%)`;
const modelScale = 29;

export function drawSeatedListener(canvas: HTMLCanvasElement, view: SpatialView, showHeading = true) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const scale = Math.min(canvas.ownerDocument.defaultView?.devicePixelRatio || 1, 3);
  const resolution = Math.round(canvasSize * scale);
  if (canvas.width !== resolution || canvas.height !== resolution) {
    canvas.width = resolution;
    canvas.height = resolution;
  }

  ctx.setTransform(resolution / canvasSize, 0, 0, resolution / canvasSize, 0, 0);
  ctx.clearRect(0, 0, canvasSize, canvasSize);
  ctx.lineWidth = 0.45;
  ctx.lineJoin = "round";

  const project = createSpatialProjection(view);
  const visibleFaces = listenerFaces
    .filter((face) => project(face.normal).depth > 0)
    .map((face) => {
      const points = face.vertices.map(project);
      const depth = points.reduce((total, point) => total + point.depth, 0) / points.length;
      return { color: face.color, points, depth };
    })
    .sort((a, b) => a.depth - b.depth);

  const trace = (points: { x: number; y: number }[]) => {
    ctx.beginPath();
    points.forEach(({ x, y }, index) => {
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  };

  for (const { color, points } of visibleFaces) {
    trace(points.map(({ x, y }) => ({
      x: earCenter.x + x * modelScale,
      y: earCenter.y + y * modelScale,
    })));
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.fill();
    ctx.stroke();
  }

  if (!showHeading) return;

  // Keep the arrow legible when the map's front axis is foreshortened.
  const front = project([0, 0, 1]);
  const length = Math.hypot(front.x, front.y);
  if (!length) return;
  const heading = { x: front.x / length, y: front.y / length };
  const arrowOffset = { x: earCenter.x - heading.y * 7, y: earCenter.y + heading.x * 7 };
  const arrowTip = { x: arrowOffset.x + heading.x * 17, y: arrowOffset.y + heading.y * 17 };
  const arrowBase = { x: arrowOffset.x + heading.x * 12, y: arrowOffset.y + heading.y * 12 };
  trace([
    arrowTip,
    { x: arrowBase.x - heading.y * 3, y: arrowBase.y + heading.x * 3 },
    { x: arrowBase.x + heading.y * 3, y: arrowBase.y - heading.x * 3 },
  ]);
  ctx.fillStyle = "#f5d477";
  ctx.strokeStyle = "#392c23";
  ctx.lineWidth = 0.8;
  ctx.fill();
  ctx.stroke();
}

interface Props {
  view: SpatialView;
  label: string;
}

export function SeatedListener({ view, label }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { yaw, pitch } = view;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) drawSeatedListener(canvas, { yaw, pitch });
  }, [yaw, pitch]);

  return (
    <canvas
      ref={canvasRef}
      width={canvasSize}
      height={canvasSize}
      aria-hidden="true"
      title={label}
      style={{ transform: seatedListenerAlignment }}
      className="absolute left-1/2 top-1/2 size-[min(22%,4.5rem)] drop-shadow-sm"
    />
  );
}
