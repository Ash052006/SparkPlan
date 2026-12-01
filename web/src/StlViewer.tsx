import { KeyboardEvent, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { EnclosureStyle, GeometryPackedPart, GeometryReport } from "./api";
import { Theme } from "./theme";

type ViewMode = "base" | "lid" | "assembled";

type Props = {
  baseUrl: string;
  lidUrl: string;
  assembledUrl?: string | null;
  geometryReport?: GeometryReport | null;
  theme: Theme;
};

type TaggedPartGroup = {
  group: THREE.Group;
  mount: string;
  baseZ: number;
};

type SceneState = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;
  group: THREE.Group;
  base: THREE.Mesh;
  lid: THREE.Mesh;
  partsRoot: THREE.Group;
  taggedParts: TaggedPartGroup[];
  gridHelper: THREE.GridHelper;
  baseMaterial: THREE.MeshStandardMaterial;
  lidMaterial: THREE.MeshStandardMaterial;
  lidOffset: number;
  maxDimension: number;
};

const VIEW_LABELS: { value: ViewMode; label: string }[] = [
  { value: "base", label: "Base" },
  { value: "lid", label: "Lid" },
  { value: "assembled", label: "Assembled" },
];

const STYLE_LABELS: Record<EnclosureStyle, string> = {
  auto: "Standard Box",
  standard_box: "Standard Box",
  desk_console: "Desk Console (Sloped)",
  wall_mount: "Wall-Mount Flanged",
  vented_chassis: "Vented Chassis",
  compact_pod: "Compact Rounded Pod",
};

function partColorForId(partId: string): { body: number; accent: number; role: string } {
  const pid = partId.toLowerCase();
  if (pid.includes("esp32")) return { body: 0x0f766e, accent: 0xcbd5e1, role: "MCU" };
  if (pid.includes("oled") || pid.includes("lcd"))
    return { body: 0x1d4ed8, accent: 0x38bdf8, role: "Display" };
  if (pid.includes("buzzer")) return { body: 0xb45309, accent: 0xfbbf24, role: "Audio" };
  if (pid.includes("relay") || pid.includes("servo"))
    return { body: 0x2563eb, accent: 0x93c5fd, role: "Actuator" };
  if (pid.includes("led") || pid.includes("neopixel"))
    return { body: 0x9333ea, accent: 0xf472b6, role: "Light" };
  if (pid.includes("battery") || pid.includes("boost"))
    return { body: 0x334155, accent: 0xf59e0b, role: "Power" };
  return { body: 0x7c3aed, accent: 0xa78bfa, role: "Sensor" };
}

function buildInternalPartMeshes(
  report: GeometryReport | null | undefined,
): { partsRoot: THREE.Group; taggedParts: TaggedPartGroup[] } {
  const partsRoot = new THREE.Group();
  const taggedParts: TaggedPartGroup[] = [];
  const layout = report?.layout;
  if (!layout || !Array.isArray(layout.parts)) {
    return { partsRoot, taggedParts };
  }

  const wallMm = layout.config?.wall_mm ?? 2.4;
  const floorMm = layout.config?.floor_mm ?? 2.4;

  for (const part of layout.parts) {
    const partGroup = new THREE.Group();
    const { body, accent } = partColorForId(part.part_id);
    const bodyMat = new THREE.MeshStandardMaterial({
      color: body,
      metalness: 0.15,
      roughness: 0.45,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: accent,
      metalness: 0.35,
      roughness: 0.3,
    });

    const sx = Math.max(part.size_x_mm, 2);
    const sy = Math.max(part.size_y_mm, 2);
    const sz = Math.max(part.size_z_mm, 1.5);

    const pid = part.part_id.toLowerCase();
    if (pid.includes("buzzer") || pid.includes("neopixel")) {
      const r = Math.min(sx, sy) * 0.45;
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, sz, 24), bodyMat);
      cyl.rotation.x = Math.PI / 2;
      partGroup.add(cyl);
      const hole = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 0.28, r * 0.28, sz + 0.4, 16),
        accentMat,
      );
      hole.rotation.x = Math.PI / 2;
      partGroup.add(hole);
    } else {
      const box = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), bodyMat);
      partGroup.add(box);

      if (pid.includes("esp32")) {
        const shield = new THREE.Mesh(
          new THREE.BoxGeometry(sx * 0.32, sy * 0.62, sz * 0.32),
          accentMat,
        );
        shield.position.set(sx * 0.22, 0, sz * 0.4);
        partGroup.add(shield);
      } else if (pid.includes("oled") || pid.includes("lcd")) {
        const screen = new THREE.Mesh(
          new THREE.BoxGeometry(sx * 0.8, sy * 0.56, 0.8),
          accentMat,
        );
        screen.position.set(0, 0, sz / 2 + 0.2);
        partGroup.add(screen);
      } else if (pid.includes("sr04") || pid.includes("ultrasonic")) {
        const transR = Math.min(sx, sy) * 0.22;
        for (const offset of [-sx * 0.24, sx * 0.24]) {
          const cup = new THREE.Mesh(
            new THREE.CylinderGeometry(transR, transR, sz * 0.65, 18),
            accentMat,
          );
          cup.position.set(offset, 0, sz * 0.2);
          partGroup.add(cup);
        }
      }
    }

    const cx = wallMm + part.x_mm + sx / 2;
    const cy = wallMm + part.y_mm + sy / 2;
    const cz = floorMm + part.z_mm + sz / 2;
    partGroup.position.set(cx, cy, cz);
    partGroup.userData = { part };

    partsRoot.add(partGroup);
    taggedParts.push({ group: partGroup, mount: part.mount, baseZ: cz });
  }

  return { partsRoot, taggedParts };
}

function boundsOf(mesh: THREE.Object3D): THREE.Box3 {
  return new THREE.Box3().setFromObject(mesh);
}

function fitCamera(state: SceneState, target: THREE.Box3): void {
  const center = target.getCenter(new THREE.Vector3());
  const size = target.getSize(new THREE.Vector3());
  const maxDimension = Math.max(size.x, size.y, size.z, 1);
  state.maxDimension = maxDimension;
  const distance = maxDimension * 1.9;
  const direction = new THREE.Vector3(1, -1.25, 0.85).normalize();
  state.camera.position.copy(center).addScaledVector(direction, distance);
  state.camera.near = Math.max(distance / 100, 0.1);
  state.camera.far = distance * 20;
  state.camera.updateProjectionMatrix();
  state.controls.target.copy(center);
  state.controls.minDistance = maxDimension * 0.45;
  state.controls.maxDistance = maxDimension * 8;
  state.controls.update();
}

function applyView(
  state: SceneState,
  mode: ViewMode,
  exploded: number,
  xray: boolean,
  showParts: boolean,
  theme: Theme,
  fit: boolean,
): void {
  state.base.visible = mode !== "lid";
  state.lid.visible = mode !== "base";
  state.partsRoot.visible = showParts && state.taggedParts.length > 0;

  if (mode === "assembled") {
    state.lid.position.z = state.lidOffset + exploded;
  } else {
    state.lid.position.z = 0;
  }

  for (const tp of state.taggedParts) {
    if (mode === "base") {
      tp.group.visible = tp.mount !== "lid";
      tp.group.position.z = tp.baseZ;
    } else if (mode === "lid") {
      tp.group.visible = tp.mount === "lid";
      tp.group.position.z = tp.baseZ - state.lidOffset;
    } else {
      tp.group.visible = true;
      tp.group.position.z = tp.mount === "lid" ? tp.baseZ + exploded : tp.baseZ;
    }
  }

  const translucent = xray && state.taggedParts.length > 0 && mode === "assembled";
  state.baseMaterial.transparent = translucent;
  state.baseMaterial.opacity = translucent ? 0.36 : 1.0;
  state.baseMaterial.depthWrite = !translucent;
  state.lidMaterial.transparent = translucent;
  state.lidMaterial.opacity = translucent ? 0.42 : 1.0;
  state.lidMaterial.depthWrite = !translucent;

  if (theme === "dark") {
    state.scene.background = new THREE.Color(0x0b0d11);
    state.baseMaterial.color.set(0x8fa7ff);
    state.lidMaterial.color.set(0x64d9a4);
  } else {
    state.scene.background = new THREE.Color(0xf4f6fb);
    state.baseMaterial.color.set(0x3557c8);
    state.lidMaterial.color.set(0x0f9f6e);
  }
  state.baseMaterial.needsUpdate = true;
  state.lidMaterial.needsUpdate = true;

  if (!fit) return;
  if (mode === "base") fitCamera(state, boundsOf(state.base));
  else if (mode === "lid") fitCamera(state, boundsOf(state.lid));
  else {
    const combined = boundsOf(state.base).union(boundsOf(state.lid));
    fitCamera(state, combined);
  }
}

export default function StlViewer({
  baseUrl,
  lidUrl,
  assembledUrl,
  geometryReport,
  theme,
}: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneState | null>(null);
  const modeRef = useRef<ViewMode>("assembled");
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const hasParts = Boolean(geometryReport?.layout?.parts?.length);
  const [mode, setMode] = useState<ViewMode>("assembled");
  const [exploded, setExploded] = useState(0);
  const [xray, setXray] = useState(true);
  const [showParts, setShowParts] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    setLoaded(false);
    setError("");

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(mount.clientWidth / Math.max(mount.clientHeight, 1), 0.1),
      0.1,
      5000,
    );
    camera.up.set(0, 1, 0);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setError("WebGL is not available in this browser.");
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(Math.max(mount.clientWidth, 1), Math.max(mount.clientHeight, 1));
    mount.appendChild(renderer.domElement);

    scene.add(new THREE.AmbientLight(0xffffff, 1.55));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(70, -50, 120);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x88aaff, 0.9);
    fill.position.set(-80, 40, -40);
    scene.add(fill);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.screenSpacePanning = true;

    const group = new THREE.Group();
    group.rotation.x = -Math.PI / 2;
    scene.add(group);

    const gridColor = themeRef.current === "dark" ? 0x26324d : 0xcbd5e1;
    const gridSub = themeRef.current === "dark" ? 0x171d2c : 0xe2e8f0;
    const gridHelper = new THREE.GridHelper(220, 22, gridColor, gridSub);
    scene.add(gridHelper);

    const baseMaterial = new THREE.MeshStandardMaterial({
      color: 0x8fa7ff,
      metalness: 0.08,
      roughness: 0.58,
    });
    const lidMaterial = new THREE.MeshStandardMaterial({
      color: 0x64d9a4,
      metalness: 0.08,
      roughness: 0.52,
    });

    let cancelled = false;
    let frame = 0;
    let resizeObserver: ResizeObserver | null = null;

    const loader = new STLLoader();
    const assembledPromise = assembledUrl
      ? loader.loadAsync(assembledUrl).catch(() => null)
      : Promise.resolve(null);

    Promise.all([loader.loadAsync(baseUrl), loader.loadAsync(lidUrl), assembledPromise])
      .then(([baseGeometry, lidGeometry, assembledGeometry]) => {
        if (cancelled) {
          baseGeometry.dispose();
          lidGeometry.dispose();
          assembledGeometry?.dispose();
          return;
        }

        const base = new THREE.Mesh(baseGeometry, baseMaterial);
        const lid = new THREE.Mesh(lidGeometry, lidMaterial);
        const baseBounds = new THREE.Box3().setFromBufferAttribute(
          baseGeometry.getAttribute("position") as THREE.BufferAttribute,
        );
        const lidBounds = new THREE.Box3().setFromBufferAttribute(
          lidGeometry.getAttribute("position") as THREE.BufferAttribute,
        );
        const assembledMaxZ = assembledGeometry
          ? new THREE.Box3().setFromBufferAttribute(
              assembledGeometry.getAttribute("position") as THREE.BufferAttribute,
            ).max.z
          : null;
        const lidOffset =
          assembledMaxZ !== null ? assembledMaxZ - lidBounds.max.z : baseBounds.max.z;
        assembledGeometry?.dispose();

        const { partsRoot, taggedParts } = buildInternalPartMeshes(geometryReport);
        const outerCenter = baseBounds.getCenter(new THREE.Vector3());
        gridHelper.position.set(outerCenter.x, 0, -outerCenter.y);

        group.add(base, lid, partsRoot);
        const handles: SceneState = {
          scene,
          camera,
          renderer,
          controls,
          group,
          base,
          lid,
          partsRoot,
          taggedParts,
          gridHelper,
          baseMaterial,
          lidMaterial,
          lidOffset,
          maxDimension: 1,
        };
        sceneRef.current = handles;
        applyView(handles, modeRef.current, 0, xray, showParts, themeRef.current, true);
        setLoaded(true);

        const animate = () => {
          frame = window.requestAnimationFrame(animate);
          controls.update();
          renderer.render(scene, camera);
        };
        animate();

        const resize = () => {
          const width = mount.clientWidth;
          const height = mount.clientHeight;
          if (width <= 0 || height <= 0) return;
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
          renderer.setSize(width, height);
        };
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(mount);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the STL enclosure files.");
      });

    return () => {
      cancelled = true;
      sceneRef.current = null;
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      controls.dispose();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          if (Array.isArray(object.material)) {
            object.material.forEach((m) => m.dispose());
          } else if (
            object.material !== baseMaterial &&
            object.material !== lidMaterial
          ) {
            object.material.dispose();
          }
        }
      });
      gridHelper.dispose();
      baseMaterial.dispose();
      lidMaterial.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [baseUrl, lidUrl, assembledUrl, geometryReport]);

  useEffect(() => {
    const handles = sceneRef.current;
    if (!handles) return;
    const fit = modeRef.current !== mode;
    modeRef.current = mode;
    applyView(handles, mode, exploded, xray, showParts, theme, fit);
  }, [mode, exploded, xray, showParts, theme, loaded]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const state = sceneRef.current;
    if (!state) return;
    const offset = state.camera.position.clone().sub(state.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    const angleStep = 0.12;
    let handled = true;
    if (event.key === "ArrowLeft") spherical.theta -= angleStep;
    else if (event.key === "ArrowRight") spherical.theta += angleStep;
    else if (event.key === "ArrowUp") spherical.phi -= angleStep;
    else if (event.key === "ArrowDown") spherical.phi += angleStep;
    else if (event.key === "+" || event.key === "=") spherical.radius *= 0.9;
    else if (event.key === "-" || event.key === "_") spherical.radius *= 1.1;
    else handled = false;
    if (!handled) return;
    event.preventDefault();
    spherical.phi = THREE.MathUtils.clamp(spherical.phi, 0.08, Math.PI - 0.08);
    spherical.radius = THREE.MathUtils.clamp(
      spherical.radius,
      state.controls.minDistance,
      state.controls.maxDistance,
    );
    state.camera.position
      .copy(state.controls.target)
      .add(new THREE.Vector3().setFromSpherical(spherical));
    state.controls.update();
  }

  const layout = geometryReport?.layout;
  const styleName = layout?.enclosure_style ? STYLE_LABELS[layout.enclosure_style] : null;
  const outer = layout?.outer_mm;
  const packedParts: GeometryPackedPart[] = layout?.parts ?? [];

  return (
    <div className="viewer-shell">
      {layout && (
        <div className="viewer-meta-strip">
          {styleName && <span className="viewer-style-pill">{styleName}</span>}
          {outer && (
            <span className="viewer-dim-pill">
              {outer[0].toFixed(1)} × {outer[1].toFixed(1)} × {outer[2].toFixed(1)} mm
            </span>
          )}
          {packedParts.length > 0 && (
            <span className="viewer-parts-count">{packedParts.length} components inside</span>
          )}
        </div>
      )}

      <div className="viewer-toolbar">
        <div className="segmented" role="group" aria-label="Enclosure view">
          {VIEW_LABELS.map((view) => (
            <button
              key={view.value}
              type="button"
              className={mode === view.value ? "segment active" : "segment"}
              aria-pressed={mode === view.value}
              onClick={() => setMode(view.value)}
            >
              {view.label}
            </button>
          ))}
        </div>

        {hasParts && (
          <div className="segmented" role="group" aria-label="Inspection layers">
            <button
              type="button"
              className={xray ? "segment active" : "segment"}
              aria-pressed={xray}
              onClick={() => setXray((prev) => !prev)}
              disabled={mode !== "assembled"}
              title="Make the shell translucent to inspect packed internal electronics"
            >
              X-Ray
            </button>
            <button
              type="button"
              className={showParts ? "segment active" : "segment"}
              aria-pressed={showParts}
              onClick={() => setShowParts((prev) => !prev)}
              title="Show internal PCB and sensor mockups"
            >
              Parts
            </button>
          </div>
        )}

        <label className="explode-control">
          <span>Exploded</span>
          <input
            type="range"
            min={0}
            max={40}
            step={1}
            value={exploded}
            disabled={mode !== "assembled"}
            onChange={(event) => setExploded(Number(event.target.value))}
            aria-label="Exploded view distance in millimetres"
          />
          <span className="range-value">{exploded} mm</span>
        </label>
      </div>

      <div
        className="viewer-canvas"
        ref={mountRef}
        role="img"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        aria-label="Interactive 3D view of the enclosure. Drag or use arrow keys to orbit and scroll or use plus and minus to zoom."
      >
        {!loaded && !error && <div className="viewer-overlay">Loading enclosure...</div>}
        {error && (
          <div className="viewer-overlay viewer-error" role="alert">
            {error}
          </div>
        )}
      </div>

      {packedParts.length > 0 && showParts && (
        <div className="viewer-part-legend">
          {packedParts.map((part) => {
            const { body, role } = partColorForId(part.part_id);
            const hex = `#${body.toString(16).padStart(6, "0")}`;
            return (
              <span key={part.instance_id} className="viewer-legend-item">
                <span className="viewer-legend-swatch" style={{ background: hex }} />
                <code>{part.instance_id}</code>
                <span className="muted">
                  ({role} · {part.mount})
                </span>
              </span>
            );
          })}
        </div>
      )}

      <p className="hint">
        Drag or use arrow keys to orbit; scroll or use plus and minus to zoom. The exploded view is
        illustrative and is not a fit check.
      </p>
    </div>
  );
}
