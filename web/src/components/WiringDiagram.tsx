import { useMemo, useState } from "react";
import { Connection, SpecPart, SupportedSpec } from "../api";

type Props = {
  spec: SupportedSpec;
};

type PinCoord = {
  name: string;
  x: number;
  y: number;
  side: "left" | "right";
};

type PlacedModule = {
  part: SpecPart;
  x: number;
  y: number;
  w: number;
  h: number;
  pins: Map<string, PinCoord>;
};

const ROLE_COLORS: Record<string, { stroke: string; label: string }> = {
  rail: { stroke: "#ef4444", label: "Power Rail" },
  gnd: { stroke: "#64748b", label: "Ground" },
  sda: { stroke: "#38bdf8", label: "I2C SDA" },
  scl: { stroke: "#facc15", label: "I2C SCL" },
  passive: { stroke: "#c084fc", label: "Passive" },
  signal: { stroke: "#22c55e", label: "GPIO Signal" },
};

function wireColor(role: string): string {
  return (ROLE_COLORS[role] ?? ROLE_COLORS.signal).stroke;
}

function collectPinsByInstance(spec: SupportedSpec): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const p of spec.parts) {
    map.set(p.instance_id, []);
  }
  const addPin = (inst: string, pin: string) => {
    const list = map.get(inst);
    if (list && !list.includes(pin)) {
      list.push(pin);
    }
  };
  for (const c of spec.connections) {
    addPin(c.from_instance, c.from_pin);
    addPin(c.to_instance, c.to_pin);
  }
  return map;
}

function sortPins(pins: string[]): string[] {
  const rank = (p: string) => {
    const up = p.toUpperCase();
    if (up.includes("5V") || up.includes("3V3") || up.includes("VCC") || up.includes("BAT+")) return 0;
    if (up.includes("GND") || up.includes("BAT-")) return 1;
    if (up === "21" || up.includes("SDA")) return 2;
    if (up === "22" || up.includes("SCL")) return 3;
    return 4;
  };
  return [...pins].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function renderFootprint(part: SpecPart, x: number, y: number, w: number, h: number) {
  const pid = part.part_id.toLowerCase();

  if (pid.includes("esp32")) {
    return (
      <g>
        {/* Dark matte ESP32 PCB */}
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#111827" stroke="#334155" strokeWidth={1.6} />
        {/* USB-C/Micro port */}
        <rect x={x + w / 2 - 16} y={y - 4} width={32} height={11} rx={2} fill="#94a3b8" stroke="#cbd5e1" strokeWidth={0.8} />
        {/* RF Metal Shield */}
        <rect x={x + 26} y={y + 18} width={w - 52} height={54} rx={4} fill="#475569" stroke="#94a3b8" strokeWidth={1} />
        <text x={x + w / 2} y={y + 42} textAnchor="middle" fontSize={8.5} fontWeight="700" fill="#e2e8f0" fontFamily="monospace">
          ESP-WROOM-32
        </text>
        <text x={x + w / 2} y={y + 56} textAnchor="middle" fontSize={7} fill="#94a3b8" fontFamily="monospace">
          Wi-Fi + BLE
        </text>
        {/* Gold mounting holes */}
        <circle cx={x + 10} cy={y + 10} r={3} fill="none" stroke="#eab308" strokeWidth={1.4} />
        <circle cx={x + w - 10} cy={y + 10} r={3} fill="none" stroke="#eab308" strokeWidth={1.4} />
        <circle cx={x + 10} cy={y + h - 10} r={3} fill="none" stroke="#eab308" strokeWidth={1.4} />
        <circle cx={x + w - 10} cy={y + h - 10} r={3} fill="none" stroke="#eab308" strokeWidth={1.4} />
      </g>
    );
  }

  if (pid.includes("oled") || pid.includes("lcd")) {
    const isLcd = pid.includes("lcd");
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={7}
          fill={isLcd ? "#065f46" : "#1e3a8a"}
          stroke={isLcd ? "#34d399" : "#60a5fa"}
          strokeWidth={1.5}
        />
        {/* Active Screen Viewport */}
        <rect
          x={x + 14}
          y={y + 12}
          width={w - 28}
          height={h - 24}
          rx={3}
          fill={isLcd ? "#064e3b" : "#020617"}
          stroke={isLcd ? "#a7f3d0" : "#38bdf8"}
          strokeWidth={1}
        />
        <text
          x={x + w / 2}
          y={y + h / 2 - 2}
          textAnchor="middle"
          fontSize={8.5}
          fontFamily="monospace"
          fontWeight="700"
          fill={isLcd ? "#6ee7b7" : "#38bdf8"}
        >
          {isLcd ? "16x2 LCD" : "128x64 OLED"}
        </text>
        <text
          x={x + w / 2}
          y={y + h / 2 + 10}
          textAnchor="middle"
          fontSize={7}
          fontFamily="monospace"
          fill={isLcd ? "#a7f3d0" : "#93c5fd"}
        >
          I2C DISPLAY
        </text>
      </g>
    );
  }

  if (pid.includes("dht22") || pid.includes("bme280") || pid.includes("mpu6050")) {
    const isDht = pid.includes("dht");
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={7}
          fill={isDht ? "#f8fafc" : "#4c1d95"}
          stroke={isDht ? "#94a3b8" : "#a78bfa"}
          strokeWidth={1.5}
        />
        {isDht ? (
          <>
            {/* Perforated DHT22 sensor grid */}
            {[0, 1, 2].map((row) =>
              [0, 1, 2, 3].map((col) => (
                <rect
                  key={`${row}-${col}`}
                  x={x + 26 + col * 14}
                  y={y + 12 + row * 12}
                  width={9}
                  height={7}
                  rx={1.5}
                  fill="#cbd5e1"
                />
              )),
            )}
            <text x={x + w / 2} y={y + h - 8} textAnchor="middle" fontSize={8} fontWeight="700" fill="#334155" fontFamily="monospace">
              DHT22
            </text>
          </>
        ) : (
          <>
            <rect x={x + w / 2 - 12} y={y + h / 2 - 12} width={24} height={24} rx={3} fill="#e2e8f0" />
            <text x={x + w / 2} y={y + h - 8} textAnchor="middle" fontSize={8} fontWeight="700" fill="#ede9fe" fontFamily="monospace">
              {pid.includes("bme") ? "BME280" : "MPU6050"}
            </text>
          </>
        )}
      </g>
    );
  }

  if (pid.includes("sr04") || pid.includes("ultrasonic")) {
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={7} fill="#1d4ed8" stroke="#60a5fa" strokeWidth={1.5} />
        <circle cx={x + w * 0.33} cy={y + h / 2} r={16} fill="#94a3b8" stroke="#e2e8f0" strokeWidth={1.5} />
        <circle cx={x + w * 0.33} cy={y + h / 2} r={10} fill="#1e293b" />
        <circle cx={x + w * 0.67} cy={y + h / 2} r={16} fill="#94a3b8" stroke="#e2e8f0" strokeWidth={1.5} />
        <circle cx={x + w * 0.67} cy={y + h / 2} r={10} fill="#1e293b" />
        <text x={x + w / 2} y={y + h - 7} textAnchor="middle" fontSize={7.5} fontWeight="700" fill="#dbeafe" fontFamily="monospace">
          HC-SR04
        </text>
      </g>
    );
  }

  if (pid.includes("neopixel")) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const r = Math.min(w, h) * 0.34;
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#0f172a" stroke="#475569" strokeWidth={1.4} />
        <circle cx={cx} cy={cy} r={r + 5} fill="none" stroke="#1e293b" strokeWidth={10} />
        {Array.from({ length: 12 }).map((_, i) => {
          const angle = (i / 12) * Math.PI * 2;
          const hue = (i * 30) % 360;
          return (
            <circle
              key={i}
              cx={cx + Math.cos(angle) * r}
              cy={cy + Math.sin(angle) * r}
              r={3.3}
              fill={`hsl(${hue}, 90%, 62%)`}
            />
          );
        })}
      </g>
    );
  }

  if (pid.includes("buzzer")) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#1e1b4b" stroke="#818cf8" strokeWidth={1.4} />
        <circle cx={cx} cy={cy} r={20} fill="#09090b" stroke="#64748b" strokeWidth={1.5} />
        <circle cx={cx} cy={cy} r={5} fill="#cbd5e1" />
        <text x={cx} y={y + h - 6} textAnchor="middle" fontSize={7.5} fill="#c7d2fe" fontFamily="monospace">
          BUZZER
        </text>
      </g>
    );
  }

  if (pid.includes("pir")) {
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#064e3b" stroke="#34d399" strokeWidth={1.4} />
        <circle cx={x + w / 2} cy={y + h / 2} r={20} fill="#f1f5f9" stroke="#cbd5e1" strokeWidth={1.5} />
        <circle cx={x + w / 2} cy={y + h / 2} r={12} fill="none" stroke="#94a3b8" strokeDasharray="3 2" />
        <text x={x + w / 2} y={y + h - 6} textAnchor="middle" fontSize={7.5} fill="#a7f3d0" fontFamily="monospace">
          PIR MOTION
        </text>
      </g>
    );
  }

  if (pid.includes("soil")) {
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={7} fill="#171717" stroke="#eab308" strokeWidth={1.4} />
        <rect x={x + w * 0.34} y={y + 18} width={8} height={h - 26} rx={3} fill="#ca8a04" />
        <rect x={x + w * 0.58} y={y + 18} width={8} height={h - 26} rx={3} fill="#ca8a04" />
        <text x={x + w / 2} y={y + 13} textAnchor="middle" fontSize={7.5} fontWeight="700" fill="#fde047" fontFamily="monospace">
          SOIL PROBE
        </text>
      </g>
    );
  }

  if (pid.includes("led")) {
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#18181b" stroke="#f43f5e" strokeWidth={1.4} />
        <circle cx={x + w / 2} cy={y + h / 2 - 2} r={14} fill="#fb7185" opacity={0.85} stroke="#ffe4e6" strokeWidth={1.4} />
        <text x={x + w / 2} y={y + h - 7} textAnchor="middle" fontSize={7.5} fontWeight="700" fill="#fecdd3" fontFamily="monospace">
          LED
        </text>
      </g>
    );
  }

  if (pid.includes("resistor")) {
    return (
      <g>
        <rect x={x} y={y} width={w} height={h} rx={8} fill="#1c1917" stroke="#a8a29e" strokeWidth={1.2} />
        <line x1={x + 16} y1={y + h / 2} x2={x + w - 16} y2={y + h / 2} stroke="#cbd5e1" strokeWidth={2} />
        <rect x={x + w / 2 - 18} y={y + h / 2 - 8} width={36} height={16} rx={5} fill="#d6b88d" />
        <rect x={x + w / 2 - 11} y={y + h / 2 - 8} width={3} height={16} fill="#dc2626" />
        <rect x={x + w / 2 - 3} y={y + h / 2 - 8} width={3} height={16} fill="#dc2626" />
        <rect x={x + w / 2 + 5} y={y + h / 2 - 8} width={3} height={16} fill="#78350f" />
        <text x={x + w / 2} y={y + h - 6} textAnchor="middle" fontSize={7.5} fill="#e7e5e4" fontFamily="monospace">
          220Ω RES
        </text>
      </g>
    );
  }

  if (pid.includes("servo") || pid.includes("relay")) {
    const isRelay = pid.includes("relay");
    return (
      <g>
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={7}
          fill={isRelay ? "#0c4a6e" : "#1e3a8a"}
          stroke="#38bdf8"
          strokeWidth={1.4}
        />
        {isRelay ? (
          <rect x={x + w - 28} y={y + 12} width={18} height={h - 24} rx={2} fill="#16a34a" />
        ) : (
          <circle cx={x + w * 0.65} cy={y + h / 2} r={14} fill="#f8fafc" stroke="#94a3b8" strokeWidth={1.5} />
        )}
        <text x={x + w * 0.36} y={y + h / 2 + 3} textAnchor="middle" fontSize={8} fontWeight="700" fill="#e0f2fe" fontFamily="monospace">
          {isRelay ? "RELAY" : "SERVO"}
        </text>
      </g>
    );
  }

  // Generic catalog sensor / power module
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={8} fill="#1e293b" stroke="#64748b" strokeWidth={1.4} />
      <rect x={x + w / 2 - 12} y={y + h / 2 - 12} width={24} height={24} rx={4} fill="#334155" />
      <text x={x + w / 2} y={y + h - 7} textAnchor="middle" fontSize={7.5} fontWeight="700" fill="#cbd5e1" fontFamily="monospace">
        {part.instance_id.toUpperCase()}
      </text>
    </g>
  );
}

export default function WiringDiagram({ spec }: Props) {
  const [hoveredWire, setHoveredWire] = useState<number | null>(null);
  const [hoveredInst, setHoveredInst] = useState<string | null>(null);

  const diagram = useMemo(() => {
    const pinsByInst = collectPinsByInstance(spec);
    const board =
      spec.parts.find((p) => p.part_id.startsWith("esp32")) ?? spec.parts[0];
    const peripherals = spec.parts.filter((p) => p.instance_id !== board?.instance_id);

    const boardPins = sortPins(pinsByInst.get(board.instance_id) ?? []);
    const boardW = 164;
    const boardH = Math.max(156, boardPins.length * 24 + 44);

    const periphW = 148;
    const periphGap = 24;
    const placed: PlacedModule[] = [];

    // Place peripherals cleanly stacked vertically on the right side
    const periphHeights = peripherals.map((p) => {
      const pCount = (pinsByInst.get(p.instance_id) ?? []).length;
      return Math.max(68, pCount * 20 + 22);
    });
    const totalRightH =
      periphHeights.reduce((acc, val) => acc + val, 0) +
      Math.max(0, peripherals.length - 1) * periphGap;

    const canvasH = Math.max(300, boardH + 80, totalRightH + 80);
    const canvasW = 720;

    // Board centered vertically on left
    const bx = 54;
    const by = (canvasH - boardH) / 2;
    const boardPinMap = new Map<string, PinCoord>();
    boardPins.forEach((pin, idx) => {
      const py = by + 28 + idx * ((boardH - 44) / Math.max(1, boardPins.length - 1 || 1));
      boardPinMap.set(pin, {
        name: pin,
        x: bx + boardW,
        y: boardPins.length === 1 ? by + boardH / 2 : py,
        side: "right",
      });
    });
    placed.push({ part: board, x: bx, y: by, w: boardW, h: boardH, pins: boardPinMap });

    // Place peripherals on right column
    const rx = canvasW - periphW - 54;
    let cursorY = (canvasH - totalRightH) / 2;
    peripherals.forEach((p, idx) => {
      const ph = periphHeights[idx];
      const pPins = sortPins(pinsByInst.get(p.instance_id) ?? []);
      const pPinMap = new Map<string, PinCoord>();
      pPins.forEach((pin, pIdx) => {
        const py = cursorY + 18 + pIdx * ((ph - 36) / Math.max(1, pPins.length - 1 || 1));
        pPinMap.set(pin, {
          name: pin,
          x: rx,
          y: pPins.length === 1 ? cursorY + ph / 2 : py,
          side: "left",
        });
      });
      placed.push({ part: p, x: rx, y: cursorY, w: periphW, h: ph, pins: pPinMap });
      cursorY += ph + periphGap;
    });

    const byInst = new Map<string, PlacedModule>(placed.map((m) => [m.part.instance_id, m]));
    return { canvasW, canvasH, placed, byInst };
  }, [spec]);

  const activeConnection: Connection | null =
    hoveredWire !== null ? (spec.connections[hoveredWire] ?? null) : null;

  return (
    <div className="wiring-svg-wrap">
      <div className="wiring-svg-legend">
        {Object.entries(ROLE_COLORS).map(([role, meta]) => (
          <span key={role} className="wiring-legend-pill">
            <span className="wiring-legend-dot" style={{ background: meta.stroke }} />
            {meta.label}
          </span>
        ))}
      </div>

      <svg
        viewBox={`0 0 ${diagram.canvasW} ${diagram.canvasH}`}
        className="wiring-svg-canvas"
        role="img"
        aria-label={`Interactive pin-to-pin wiring diagram for ${spec.title}`}
      >
        <defs>
          <pattern id="wiring-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <path
              d="M 20 0 L 0 0 0 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.35"
              opacity="0.14"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#wiring-grid)" />

        {/* Orthogonal pin-to-pin Manhattan wires */}
        {spec.connections.map((conn, idx) => {
          const fromMod = diagram.byInst.get(conn.from_instance);
          const toMod = diagram.byInst.get(conn.to_instance);
          const fromPin = fromMod?.pins.get(conn.from_pin);
          const toPin = toMod?.pins.get(conn.to_pin);
          if (!fromPin || !toPin) return null;

          const color = wireColor(conn.signal_role);
          const isHighlighted =
            hoveredWire === idx ||
            hoveredInst === conn.from_instance ||
            hoveredInst === conn.to_instance;
          const dim = (hoveredWire !== null || hoveredInst !== null) && !isHighlighted;

          const x1 = fromPin.x;
          const y1 = fromPin.y;
          const x2 = toPin.x;
          const y2 = toPin.y;

          // Distinct vertical routing bus channel in the middle gap
          const total = Math.max(1, spec.connections.length);
          const channelSpan = 210;
          const channelStart = 255;
          const midX =
            x1 === x2
              ? x1 - 24 - idx * 8
              : channelStart + (idx / Math.max(1, total - 1)) * channelSpan;

          const pathD = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;

          return (
            <g
              key={`${conn.from_instance}-${conn.from_pin}-${conn.to_instance}-${conn.to_pin}-${idx}`}
              onMouseEnter={() => setHoveredWire(idx)}
              onMouseLeave={() => setHoveredWire(null)}
              style={{ cursor: "pointer" }}
            >
              {/* Invisible thick hit target */}
              <path d={pathD} fill="none" stroke="transparent" strokeWidth={10} />
              <path
                d={pathD}
                fill="none"
                stroke={color}
                strokeWidth={isHighlighted ? 3.0 : 2.0}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={dim ? 0.25 : 0.92}
              />
              <circle cx={x1} cy={y1} r={3.5} fill={color} opacity={dim ? 0.35 : 1} />
              <circle cx={x2} cy={y2} r={3.5} fill={color} opacity={dim ? 0.35 : 1} />
            </g>
          );
        })}

        {/* Hardware Modules & Pin Header Pads */}
        {diagram.placed.map((mod) => {
          const isHov = hoveredInst === mod.part.instance_id;
          return (
            <g
              key={mod.part.instance_id}
              onMouseEnter={() => setHoveredInst(mod.part.instance_id)}
              onMouseLeave={() => setHoveredInst(null)}
            >
              {renderFootprint(mod.part, mod.x, mod.y, mod.w, mod.h)}

              {/* Instance caption above part */}
              <text
                x={mod.x + mod.w / 2}
                y={mod.y - 8}
                textAnchor="middle"
                fontSize={10}
                fontWeight="700"
                fill={isHov ? "var(--primary)" : "var(--text)"}
                fontFamily="monospace"
              >
                {mod.part.label || mod.part.instance_id}
              </text>

              {/* Pin pads and labels */}
              {Array.from(mod.pins.values()).map((pin) => {
                const isRight = pin.side === "right";
                const isLightBody = mod.part.part_id.toLowerCase().includes("dht");
                return (
                  <g key={pin.name}>
                    <rect
                      x={isRight ? pin.x - 5 : pin.x - 2}
                      y={pin.y - 4}
                      width={7}
                      height={8}
                      rx={1.5}
                      fill="#eab308"
                      stroke="#713f12"
                      strokeWidth={0.7}
                    />
                    <text
                      x={isRight ? pin.x - 9 : pin.x + 9}
                      y={pin.y + 3}
                      textAnchor={isRight ? "end" : "start"}
                      fontSize={8.5}
                      fontWeight="700"
                      fill={isLightBody ? "#0f172a" : "#e2e8f0"}
                      fontFamily="monospace"
                    >
                      {pin.name}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>

      <div className="wiring-hover-bar" aria-live="polite">
        <span className="wiring-hover-readout">
          {activeConnection
            ? `${activeConnection.from_instance}.${activeConnection.from_pin} → ${activeConnection.to_instance}.${activeConnection.to_pin} (${activeConnection.signal_role})`
            : "Hover a wire or module to inspect net connections"}
        </span>
      </div>
    </div>
  );
}
