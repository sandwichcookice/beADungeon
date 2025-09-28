export function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

export function normalizeDeg(deg) {
  let value = deg % 360;
  if (value < 0) value += 360;
  return value;
}

export function rotatePoint(x, y, deg) {
  const rad = degToRad(deg);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos
  };
}

export function rotateDirection(dir, rotation) {
  return normalizeDeg(dir + rotation);
}

export function translatePoint(point, dx, dy) {
  return {
    x: point.x + dx,
    y: point.y + dy
  };
}

export function getStructureRotationStep(structure, rotationIndex) {
  const steps = structure.rotationSteps ?? 4;
  const stepDeg = 360 / steps;
  return normalizeDeg(rotationIndex * stepDeg);
}

export function computeRotatedSockets(structure, rotationIndex, position) {
  const rotation = getStructureRotationStep(structure, rotationIndex);
  const sockets = (structure.sockets ?? []).map((socket) => {
    const rotatedPos = rotatePoint(socket.x, socket.y, rotation);
    const worldPos = translatePoint(rotatedPos, position.x, position.y);
    return {
      ...socket,
      world: worldPos,
      worldDir: rotateDirection(socket.dir, rotation)
    };
  });
  return { sockets, rotation };
}

export function computeRotatedAABB(structure, rotationIndex, position) {
  const { w, h } = structure.size ?? { w: structure.grid ?? 24, h: structure.grid ?? 24 };
  const halfW = w / 2;
  const halfH = h / 2;
  const rotation = getStructureRotationStep(structure, rotationIndex);
  const corners = [
    rotatePoint(-halfW, -halfH, rotation),
    rotatePoint(halfW, -halfH, rotation),
    rotatePoint(halfW, halfH, rotation),
    rotatePoint(-halfW, halfH, rotation)
  ].map((pt) => translatePoint(pt, position.x, position.y));

  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);

  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys)
  };
}

export function aabbIntersects(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
}

export function distanceSquared(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function invertCameraTransform(camera, screen, canvasSize) {
  const { width, height } = canvasSize;
  const worldX = (screen.x - width / 2) / camera.scale + camera.x;
  const worldY = (screen.y - height / 2) / camera.scale + camera.y;
  return { x: worldX, y: worldY };
}

export function applyCameraTransform(camera, point, canvasSize) {
  const { width, height } = canvasSize;
  const screenX = (point.x - camera.x) * camera.scale + width / 2;
  const screenY = (point.y - camera.y) * camera.scale + height / 2;
  return { x: screenX, y: screenY };
}
