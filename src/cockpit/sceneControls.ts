import * as THREE from 'three';
import type { AircraftView } from './aircraftView';
import { FLIGHT_SWITCHES, STYLE_HEIGHT, SWITCH_BANK, switchLookFor, switchZ, type ResolvedSwitchLook } from './switchDesign';
import { controlPlacements, layoutFor, type ControlPlacement } from './layout';
import { cockpitControl, type CockpitControlSpec } from './controls';
import { aimNdc, isDrag, isTap, knobDragValue, knobStep, shouldSuppressClick } from './interaction';
import { knobAngle } from './knob';
import { MFD_RIGHT_PAGES, type MfdPage } from './mfd';

/**
 * Physical cockpit controls + reliable pointer model.
 *
 * Every control is a real mesh on the airframe (front panel / side consoles /
 * MFD bezels) with a bilingual label, LED and press animation, plus an
 * invisible hit proxy much larger than the mesh. Only proxies (and the MFD
 * glass) are raycast, so cockpit structure can never occlude a control.
 *
 * Pointer model (fixes "buttons sometimes can't be clicked"):
 * - Unlocked mouse: hover raycast highlights + pointer cursor, press activates.
 * - Pointer Lock: aim is the screen-centre crosshair (NDC 0,0) — clientX/Y
 *   are frozen while locked and are never used to aim. Mousedown or E fires.
 * - Touch: only a short, still press activates; drags never mis-fire and a
 *   tap on a control never rotates the view (the press is swallowed).
 * - The click that follows an activation is swallowed so the stage does not
 *   also request Pointer Lock when a switch is operated unlocked.
 * - Knobs: vertical drag or wheel (hover / crosshair) with detent clicks;
 *   a plain tap steps once. The throttle lever drags as before.
 *
 * Activation dispatches 'cfs:sound' {name, variant}, 'cfs:cockpit-control'
 * {id, action} (tutorial judgement) and 'cfs:cockpit-interacted' {id}.
 * 'cfs:cockpit-highlight' {id|null} pulses a control for the tutorial.
 */

interface KnobConfig {
  inputId: string;
  min: number;
  max: number;
  step: number;
  wrap?: boolean;
  fallback: number;
  marker: THREE.Group;
  axis: 'x' | 'y';
}

interface RuntimeControl {
  spec: CockpitControlSpec;
  placement: ControlPlacement;
  group: THREE.Group;
  basePosition: THREE.Vector3;
  pressOffset: THREE.Vector3;
  frame: THREE.LineSegments;
  frameMat: THREE.LineBasicMaterial;
  ledMat: THREE.MeshStandardMaterial | null;
  applyState: (on: boolean) => void;
  state: boolean;
  knob: KnobConfig | null;
}

const KNOB_DEFS: Record<string, Omit<KnobConfig, 'marker' | 'axis'>> = {
  'AP-ALT': { inputId: 'ap-alt', min: 500, max: 12000, step: 500, fallback: 3000 },
  'AP-HDG': { inputId: 'ap-hdg', min: 0, max: 359, step: 5, wrap: true, fallback: 0 },
  'AP-THR': { inputId: 'ap-thr', min: 20, max: 100, step: 5, fallback: 55 },
  RNG: { inputId: 'lock-range', min: 2, max: 80, step: 2, fallback: 20 },
  SENS: { inputId: 'lock-sens', min: 10, max: 100, step: 5, fallback: 50 },
};

const SOFTKEY_PAGES: Record<string, MfdPage> = {
  'MFD-MAP': 'map', 'MFD-POD': 'pod', 'MFD-RADAR': 'radar', 'MFD-FLIGHT': 'flight',
  'MFD-STORES': 'stores', 'MFD-ILS': 'ils', 'MFD-SYS': 'sys',
};

/** Toggle ids whose LED state is driven by an external state event. */
const STATE_SYNCED = new Set(['AUTO', 'GEAR', 'CANOPY', 'APPROACH', 'ILS', 'LOCK', 'RADAR', 'NAV']);

const clickDom = (selector: string): void => {
  document.querySelector<HTMLElement>(selector)?.click();
};

export class CockpitSceneControls {
  private readonly style = document.createElement('style');
  private readonly tag = document.createElement('div');
  private group: THREE.Group;
  private controls = new Map<string, RuntimeControl>();
  private throttleHandle: THREE.Group | null = null;

  private hover: RuntimeControl | null = null;
  private hoverMfdLabel: string | null = null;
  private highlightId: string | null = null;
  private lastInteractAt = 0;
  private lastHoverAt = 0;
  private lastPointer: { x: number; y: number } | null = null;
  private pendingTap: {
    pointerId: number; x: number; y: number; at: number;
    control: RuntimeControl | null; mfd: boolean; cancelled: boolean;
  } | null = null;
  private activeThrottle: { pointerId: number; lastY: number; value: number } | null = null;
  private activeKnob: {
    pointerId: number; control: RuntimeControl; startY: number; startValue: number; moved: boolean;
  } | null = null;
  private approachActive = false;
  private autopilotEnabled = false;
  private radarPower = true;
  private currentRightPage: MfdPage = 'radar';
  private currentLeftPage: MfdPage = 'map';
  private readonly tickTimer: number;

  constructor(
    private readonly host: HTMLElement,
    private readonly aircraftView: AircraftView,
    aircraftKey = '',
  ) {
    this.group = this.buildAll(aircraftKey);
    this.aircraftView.setCockpitControls([this.group]);

    this.tag.id = 'cfs-cockpit-tag';
    this.tag.setAttribute('aria-hidden', 'true');
    document.body.append(this.tag);

    this.style.dataset.cfs3dControls = 'true';
    this.style.textContent = `
      /* 實體化：飛行中不再有懸浮 CSS 內裝。這些 DOM 只保留作 MFD 資料來源與
         程式點擊目標，不可見、也不攔截 pointer。HUD、觸控飛行控制、教學
         提示條與暫停選單不受影響；menu/paused 維持原樣。 */
      body[data-mode="flying"] #cockpit-shell,
      body[data-mode="flying"] #cockpit-shell .cockpit-config,
      body[data-mode="flying"] #cockpit-dashboard,
      body[data-mode="flying"] #contact-status,
      body[data-mode="flying"] #navigation-display,
      body[data-mode="flying"] #landing-guidance-ui,
      body[data-mode="flying"] #panel-toggles,
      body[data-mode="flying"] #status { display:none !important; pointer-events:none !important; }
      body[data-mode="crashed"] #cockpit-shell,
      body[data-mode="crashed"] #navigation-display,
      body[data-mode="crashed"] #contact-status,
      body[data-mode="crashed"] #landing-guidance-ui,
      body[data-mode="crashed"] #panel-toggles,
      body[data-mode="crashed"] #cockpit-dashboard,
      body[data-mode="crashed"] #status,
      body[data-mode="paused"] #cockpit-shell,
      body[data-mode="paused"] #navigation-display,
      body[data-mode="paused"] #contact-status,
      body[data-mode="paused"] #landing-guidance-ui,
      body[data-mode="paused"] #panel-toggles,
      body[data-mode="paused"] #cockpit-dashboard,
      body[data-mode="paused"] #status { display:none !important; }
      body:not(.touch) #touch { display:none !important; }
      body.touch[data-mode="flying"] #touch { display:block !important; }
      body.touch[data-mode="crashed"] #touch,
      body.touch[data-mode="paused"] #touch { display:none !important; }
      body[data-mode="flying"][data-pointer-locked="true"] #help { opacity:.18; }
      /* Small crosshair tag naming the aimed control (not a panel). */
      #cfs-cockpit-tag {
        position:fixed; z-index:12; left:50%; top:calc(50% + 20px);
        transform:translateX(-50%); display:none; pointer-events:none;
        padding:3px 10px; border:1px solid rgba(125,255,154,.55); border-radius:3px;
        color:#e6fff0; background:rgba(0,12,8,.78);
        font:600 11px ui-monospace, Menlo, Consolas, monospace; letter-spacing:.06em;
        white-space:nowrap;
      }
      #cfs-cockpit-tag.on { display:block; }
    `;
    document.head.append(this.style);

    host.addEventListener('pointerdown', this.onPointerDown, true);
    host.addEventListener('pointermove', this.onPointerMove, true);
    host.addEventListener('pointerup', this.onPointerEnd, true);
    host.addEventListener('pointercancel', this.onPointerEnd, true);
    host.addEventListener('click', this.onClickCapture, true);
    host.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('pointerlockchange', this.onLockChange);
    window.addEventListener('cfs:throttle-state', this.onThrottleState);
    window.addEventListener('cfs:aircraft', this.onAircraft);
    window.addEventListener('cfs:autopilot-state', this.onAutopilotState);
    window.addEventListener('cfs:gear-state', this.onGearState);
    window.addEventListener('cfs:canopy-state', this.onCanopyState);
    window.addEventListener('cfs:landing-approach-state', this.onApproachState);
    window.addEventListener('cfs:radar-lock-state', this.onLockState);
    window.addEventListener('cfs:panel-toggle', this.onPanelToggle);
    window.addEventListener('cfs:mfd-page', this.onMfdPage);
    window.addEventListener('cfs:cockpit-highlight', this.onHighlight);
    window.addEventListener('cfs:flight-start', this.onFlightStart);
    this.syncStatesFromDom();
    this.tickTimer = window.setInterval(this.tick, 60);
  }

  // ---------------------------------------------------------------- building

  private buildAll(aircraftKey: string): THREE.Group {
    const layout = layoutFor(aircraftKey);
    const look = switchLookFor(aircraftKey);
    const placements = new Map(
      controlPlacements(layout, look.pitch).map((p) => [p.id, p]),
    );
    const previous = this.controls;
    this.controls = new Map();
    const group = new THREE.Group();
    group.name = 'cockpit-physical-controls';

    const plateMat = new THREE.MeshStandardMaterial({ color: look.plate, metalness: 0.7, roughness: 0.36 });
    const trimMat = new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.6, roughness: 0.45 });

    for (const consoleBox of [layout.consoleLeft, layout.consoleRight]) {
      const consoleMesh = new THREE.Mesh(new THREE.BoxGeometry(...consoleBox.size), plateMat);
      consoleMesh.position.set(...consoleBox.center);
      const skirt = new THREE.Mesh(
        new THREE.BoxGeometry(consoleBox.size[0] - 0.06, 0.14, 0.035), trimMat,
      );
      skirt.position.set(
        consoleBox.center[0], consoleBox.center[1] - 0.09,
        consoleBox.center[2] + Math.sign(consoleBox.center[2]) * (consoleBox.size[2] / 2 - 0.02),
      );
      const edge = new THREE.Mesh(new THREE.BoxGeometry(consoleBox.size[0], 0.012, 0.02), trimMat);
      edge.position.set(
        consoleBox.center[0], consoleBox.center[1] + consoleBox.size[1] / 2,
        consoleBox.center[2] - Math.sign(consoleBox.center[2]) * (consoleBox.size[2] / 2 - 0.01),
      );
      group.add(consoleMesh, skirt, edge);
    }
    const lowerPlate = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.115, 1.26), plateMat);
    lowerPlate.position.set(0.755, 0.105, 0);
    group.add(lowerPlate);
    for (const [mfd, height, yOff] of [
      [layout.mfdLeft, 0.36, -0.06],
      [layout.mfdRight, 0.44, -0.02],
    ] as const) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.03, height, 0.095), plateMat);
      strip.position.set(
        0.745, mfd.center[1] + yOff,
        mfd.center[2] + Math.sign(mfd.center[2]) * 0.265,
      );
      group.add(strip);
    }

    group.add(this.createSwitchBank(look, placements));
    group.add(this.createCenterColumn(aircraftKey, placements));
    for (const id of ['WPN', 'TGT', 'LOCK', 'FIRE', 'GUN', 'CHAFF', 'FLARE',
      'MFD-MAP', 'MFD-POD', 'NAV', 'MFD-RADAR', 'MFD-FLIGHT', 'MFD-STORES',
      'MFD-ILS', 'MFD-SYS', 'PAGE']) {
      group.add(this.createPanelButton(placements.get(id)!, look));
    }
    for (const id of ['RADAR', 'ILS', 'GA']) {
      group.add(this.createConsoleButton(placements.get(id)!, look));
    }
    for (const id of ['RNG', 'SENS']) {
      group.add(this.createConsoleKnob(placements.get(id)!, look));
    }
    group.add(this.createThrottleLever(placements.get('THROTTLE')!));

    for (const [id, control] of this.controls) {
      const before = previous.get(id);
      if (before) {
        control.state = before.state;
        control.applyState(control.state);
      }
      if (control.knob) this.syncKnobMarker(control);
    }
    this.syncSoftkeyLeds();
    return group;
  }

  /** Register a control: invisible hit proxy + highlight frame around it. */
  private register(
    placement: ControlPlacement,
    assembly: THREE.Group,
    applyState: (on: boolean) => void,
    ledMat: THREE.MeshStandardMaterial | null,
    pressOffset: THREE.Vector3,
    knob: KnobConfig | null = null,
  ): RuntimeControl {
    const spec = cockpitControl(placement.id)!;
    const frameMat = new THREE.LineBasicMaterial({
      color: 0x7dff9a, transparent: true, opacity: 0.95, depthTest: false,
    });
    const frameSize = placement.proxySize.map((v) => v * 0.94) as [number, number, number];
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(...frameSize)),
      frameMat,
    );
    frame.position.set(...placement.center);
    frame.renderOrder = 10;
    frame.visible = false;

    const control: RuntimeControl = {
      spec,
      placement,
      group: assembly,
      basePosition: assembly.position.clone(),
      pressOffset,
      frame,
      frameMat,
      ledMat,
      applyState,
      state: false,
      knob,
    };
    const proxy = new THREE.Mesh(
      new THREE.BoxGeometry(...placement.proxySize),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
    );
    proxy.name = `hit-proxy-${spec.id.toLowerCase()}`;
    proxy.position.set(...placement.center);
    proxy.visible = false; // still raycast (three.js does not skip invisible meshes)
    proxy.userData.hitProxy = true;
    proxy.userData.control = control;
    assembly.userData.pendingProxy = proxy;
    assembly.userData.pendingFrame = frame;
    this.controls.set(spec.id, control);
    return control;
  }

  /** Wrap an assembly with its proxy + frame so buildAll adds one node. */
  private wrap(assembly: THREE.Group): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.add(assembly);
    if (assembly.userData.pendingProxy) wrapper.add(assembly.userData.pendingProxy as THREE.Object3D);
    if (assembly.userData.pendingFrame) wrapper.add(assembly.userData.pendingFrame as THREE.Object3D);
    delete assembly.userData.pendingProxy;
    delete assembly.userData.pendingFrame;
    return wrapper;
  }

  private makeLabelTexture(en: string, zh: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 112;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('無法建立座艙開關標籤');
    context.fillStyle = '#0c120f';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = 'rgba(255,255,255,.35)';
    context.lineWidth = 2;
    context.strokeRect(3, 3, canvas.width - 6, canvas.height - 6);
    context.fillStyle = '#ffffff';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '600 40px ui-sans-serif, "Noto Sans TC", sans-serif';
    context.fillText(en, canvas.width / 2, 36, 240);
    context.font = '300 30px "Noto Sans TC", ui-sans-serif, sans-serif';
    context.fillText(zh, canvas.width / 2, 80, 240);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  private labelPlane(spec: CockpitControlSpec, width: number, height: number): THREE.Mesh {
    return new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: this.makeLabelTexture(spec.en, spec.zh), transparent: true }),
    );
  }

  /** Flat label lying on a console top, readable from the pilot seat. */
  private consoleLabel(spec: CockpitControlSpec): THREE.Mesh {
    const label = this.labelPlane(spec, 0.095, 0.042);
    label.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
    ));
    label.position.set(-0.088, -0.033, 0);
    return label;
  }

  private makeLed(): { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial } {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x1a1f1c, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.2, roughness: 0.4,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 10, 8), mat);
    return { mesh, mat };
  }

  private ledApply(ledMat: THREE.MeshStandardMaterial, look: ResolvedSwitchLook): (on: boolean) => void {
    return (on) => {
      ledMat.emissive.setHex(on ? look.accent : 0x000000);
      ledMat.emissiveIntensity = on ? 1.8 : 0;
      ledMat.color.setHex(on ? look.accent : 0x1a1f1c);
    };
  }

  /** Push-button on the front panel (weapons row) or an MFD bezel soft key. */
  private createPanelButton(placement: ControlPlacement, look: ResolvedSwitchLook): THREE.Group {
    const spec = cockpitControl(placement.id)!;
    const group = new THREE.Group();
    group.name = `button-${spec.id.toLowerCase()}`;
    group.position.set(...placement.center);
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, placement.visibleSize[1] + 0.014, placement.visibleSize[2] + 0.014),
      new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.65, roughness: 0.4 }),
    );
    bezel.position.x = 0.014;
    const capColor = spec.id === 'FIRE' ? 0xb3402f
      : spec.id === 'LOCK' ? 0x8a6a2a
        : spec.id === 'CHAFF' || spec.id === 'FLARE' ? 0x3d5a4a
          : 0x252d28;
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(...placement.visibleSize),
      new THREE.MeshStandardMaterial({ color: capColor, metalness: 0.45, roughness: 0.45 }),
    );
    const label = this.labelPlane(
      spec,
      placement.visibleSize[2] - 0.006,
      placement.visibleSize[1] - 0.006,
    );
    label.rotation.y = -Math.PI / 2;
    label.position.x = -placement.visibleSize[0] / 2 - 0.0015;
    const { mesh: led, mat: ledMat } = this.makeLed();
    led.position.set(
      -placement.visibleSize[0] / 2,
      placement.visibleSize[1] / 2 + 0.002,
      placement.visibleSize[2] / 2 - 0.004,
    );
    group.add(bezel, cap, label, led);
    this.register(placement, group, this.ledApply(ledMat, look), ledMat, new THREE.Vector3(0.008, 0, 0));
    return this.wrap(group);
  }

  /** Console-top control: RADAR bat switch, ILS / G/A push-buttons. */
  private createConsoleButton(placement: ControlPlacement, look: ResolvedSwitchLook): THREE.Group {
    const spec = cockpitControl(placement.id)!;
    const group = new THREE.Group();
    group.name = `console-${spec.id.toLowerCase()}`;
    group.position.set(...placement.center);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.115, 0.016, 0.115),
      new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.65, roughness: 0.4 }),
    );
    plate.position.y = -0.042;
    group.add(plate);
    const { mesh: led, mat: ledMat } = this.makeLed();
    led.position.set(-0.042, -0.03, 0.042);
    group.add(led, this.consoleLabel(spec));

    let applyState = this.ledApply(ledMat, look);
    if (spec.id === 'RADAR') {
      const metal = new THREE.MeshStandardMaterial({ color: 0xc3cbc5, metalness: 0.9, roughness: 0.22 });
      const socket = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.037, 0.022, 12),
        new THREE.MeshStandardMaterial({ color: 0x59665f, metalness: 0.82, roughness: 0.28 }),
      );
      socket.position.y = -0.024;
      const lever = new THREE.Group();
      lever.position.y = -0.014;
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.062, 8), metal);
      shaft.position.y = 0.031;
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.02, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 }),
      );
      tip.position.y = 0.066;
      lever.add(shaft, tip);
      group.add(socket, lever);
      const ledOnly = applyState;
      applyState = (on) => { lever.rotation.z = on ? 0.5 : -0.5; ledOnly(on); };
    } else {
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.036, 0.04, 0.032, 20),
        new THREE.MeshStandardMaterial({
          color: spec.id === 'GA' ? 0xb3402f : 0x2c4a3a, metalness: 0.45, roughness: 0.45,
        }),
      );
      cap.position.y = -0.018;
      group.add(cap);
    }
    this.register(placement, group, applyState, ledMat, new THREE.Vector3(0, -0.007, 0));
    return this.wrap(group);
  }

  /** Console-top rotary knob (RNG / SENS), axis vertical. */
  private createConsoleKnob(placement: ControlPlacement, look: ResolvedSwitchLook): THREE.Group {
    const spec = cockpitControl(placement.id)!;
    const group = new THREE.Group();
    group.name = `knob-${spec.id.toLowerCase()}`;
    group.position.set(...placement.center);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.115, 0.016, 0.115),
      new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.65, roughness: 0.4 }),
    );
    plate.position.y = -0.042;
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.04, 0.038, 24),
      new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 }),
    );
    body.position.y = -0.016;
    const marker = new THREE.Group();
    marker.position.y = 0.004;
    const tick = new THREE.Mesh(
      new THREE.BoxGeometry(0.028, 0.006, 0.009),
      new THREE.MeshStandardMaterial({
        color: look.accent, emissive: look.accent, emissiveIntensity: 0.7, metalness: 0.2, roughness: 0.4,
      }),
    );
    tick.position.x = 0.02;
    marker.add(tick);
    group.add(plate, body, marker, this.consoleLabel(spec));
    const def = KNOB_DEFS[spec.id];
    this.register(
      placement, group, () => undefined, null, new THREE.Vector3(0, -0.004, 0),
      { ...def, marker, axis: 'y' },
    );
    return this.wrap(group);
  }

  /** Centre column: autopilot knobs + round dials, inside the layout envelope. */
  private createCenterColumn(
    aircraftKey: string,
    placements: Map<string, ControlPlacement>,
  ): THREE.Group {
    const layout = layoutFor(aircraftKey);
    const look = switchLookFor(aircraftKey);
    const group = new THREE.Group();
    group.name = 'cockpit-center-column';
    const knobMat = new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 });
    const accentMat = new THREE.MeshStandardMaterial({
      color: look.accent, emissive: look.accent, emissiveIntensity: 0.55, metalness: 0.2, roughness: 0.4,
    });
    for (const id of ['AP-ALT', 'AP-HDG', 'AP-THR']) {
      const placement = placements.get(id)!;
      const spec = cockpitControl(id)!;
      const knobGroup = new THREE.Group();
      knobGroup.name = `knob-${id.toLowerCase()}`;
      knobGroup.position.set(...placement.center);
      const radius = placement.visibleSize[1] / 2;
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.04, 20), knobMat);
      mesh.rotation.z = Math.PI / 2;
      const marker = new THREE.Group();
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.006, radius * 0.9, 0.008), accentMat);
      tick.position.set(-0.022, radius * 0.45, 0);
      marker.add(tick);
      const label = this.labelPlane(spec, 0.088, 0.03);
      label.rotation.y = -Math.PI / 2;
      label.position.set(-0.012, -0.047, 0);
      knobGroup.add(mesh, marker, label);
      const def = KNOB_DEFS[id];
      this.register(
        placement, knobGroup, () => undefined, null, new THREE.Vector3(0.005, 0, 0),
        { ...def, marker, axis: 'x' },
      );
      group.add(this.wrap(knobGroup));
    }
    for (const dial of layout.dials) {
      const face = new THREE.Mesh(
        new THREE.CylinderGeometry(dial.radius, dial.radius, 0.03, 24),
        new THREE.MeshStandardMaterial({ color: 0x10181a, metalness: 0.3, roughness: 0.35 }),
      );
      face.rotation.z = Math.PI / 2;
      face.position.set(...dial.center);
      const needle = new THREE.Mesh(new THREE.BoxGeometry(0.006, dial.radius * 1.5, 0.006), accentMat);
      needle.position.set(dial.center[0] - 0.017, dial.center[1], dial.center[2]);
      needle.rotation.x = 0.7;
      group.add(face, needle);
    }
    return group;
  }

  private createThrottleLever(placement: ControlPlacement): THREE.Group {
    const layout = layoutFor('').throttle;
    const group = new THREE.Group();
    group.name = 'cockpit-throttle-lever';
    group.position.set(...layout.center);
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(layout.size[0], layout.size[1], layout.size[2]),
      new THREE.MeshStandardMaterial({ color: 0x1b2922, metalness: 0.62, roughness: 0.4 }),
    );
    group.add(plate);
    const rail = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, 0.01, layout.travel, 8),
      new THREE.MeshStandardMaterial({ color: 0x87958c, metalness: 0.86, roughness: 0.25 }),
    );
    rail.rotation.z = Math.PI / 2;
    rail.position.y = 0.03;
    group.add(rail);
    const handle = new THREE.Group();
    handle.name = 'throttle-grip';
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.016, 0.07, 8),
      new THREE.MeshStandardMaterial({ color: 0x59665f, metalness: 0.82, roughness: 0.28 }),
    );
    stem.position.y = 0.05;
    const grip = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.045, 0.09),
      new THREE.MeshStandardMaterial({ color: 0x303b34, metalness: 0.38, roughness: 0.62 }),
    );
    grip.position.y = 0.1;
    handle.add(stem, grip);
    group.add(handle);
    this.throttleHandle = handle;
    const spec = cockpitControl('THROTTLE')!;
    const label = this.labelPlane(spec, 0.095, 0.042);
    label.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
    ));
    label.position.set(0, -0.028, 0.105);
    group.add(label);
    this.register(placement, group, () => undefined, null, new THREE.Vector3());
    this.setThrottleVisual(Number(document.body.dataset.throttle ?? 0.5));
    return this.wrap(group);
  }

  /** Flight switch bank (AUTO/GEAR/CANOPY/WPT/FIELD/APP), per-aircraft styling. */
  private createSwitchBank(
    look: ResolvedSwitchLook,
    placements: Map<string, ControlPlacement>,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'cockpit-physical-switches';
    const localY = SWITCH_BANK.plateY;
    const plateMat = new THREE.MeshStandardMaterial({ color: look.plate, metalness: 0.7, roughness: 0.36 });
    const metal = new THREE.MeshStandardMaterial({ color: 0xc3cbc5, metalness: 0.9, roughness: 0.22 });
    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x59665f, metalness: 0.82, roughness: 0.28 });
    const knobMat = new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 });
    const guardMat = new THREE.MeshStandardMaterial({ color: 0xb3402f, metalness: 0.25, roughness: 0.5, transparent: true, opacity: 0.82 });

    const zs = switchZ(FLIGHT_SWITCHES.length, look.pitch);
    const railWidth = (zs[zs.length - 1] - zs[0]) + SWITCH_BANK.plateWidth + 0.06;
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(SWITCH_BANK.plateDepth + 0.04, 0.03, railWidth),
      new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.6, roughness: 0.45 }),
    );
    rail.position.set(SWITCH_BANK.plateX, localY - 0.045, 0);
    group.add(rail);

    FLIGHT_SWITCHES.forEach((spec, index) => {
      const base = new THREE.Group();
      base.name = `toggle-${spec.id.toLowerCase()}`;
      base.position.set(SWITCH_BANK.plateX, localY, zs[index]);
      base.rotation.z = SWITCH_BANK.tilt;

      const plate = new THREE.Mesh(
        new THREE.BoxGeometry(SWITCH_BANK.plateDepth, SWITCH_BANK.plateHeight, SWITCH_BANK.plateWidth),
        plateMat,
      );
      base.add(plate);
      const top = SWITCH_BANK.plateHeight / 2;
      const pivot = new THREE.Group();
      pivot.position.set(0.028, top, 0);
      base.add(pivot);

      const { mesh: led, mat: ledMat } = this.makeLed();
      led.position.set(-0.048, top + 0.004, 0.036);
      base.add(led);

      let poseOn: (on: boolean) => void;
      const guarded = look.guarded.includes(spec.id);
      const style = look.style === 'guarded' || guarded ? (look.style === 'guarded' ? 'guarded' : 'bat') : look.style;
      switch (style) {
        case 'paddle': {
          const lever = new THREE.Group();
          const blade = new THREE.Mesh(new THREE.BoxGeometry(0.012, STYLE_HEIGHT.paddle, 0.05), metal);
          blade.position.y = STYLE_HEIGHT.paddle / 2;
          const grip = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 0.056), knobMat);
          grip.position.y = STYLE_HEIGHT.paddle;
          lever.add(blade, grip);
          pivot.add(lever);
          poseOn = (on) => { lever.rotation.z = on ? 0.5 : -0.5; };
          break;
        }
        case 'rocker': {
          const rocker = new THREE.Group();
          rocker.position.y = 0.02;
          const body = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.03, 0.062), knobMat);
          const edge = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.008, 0.066), metal);
          edge.position.y = 0.016;
          rocker.add(body, edge);
          pivot.add(rocker);
          const lugs = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.07), darkMetal);
          lugs.position.y = 0.005;
          pivot.add(lugs);
          poseOn = (on) => { rocker.rotation.z = on ? -0.3 : 0.3; };
          break;
        }
        case 'slide': {
          const track = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.01, 0.034), darkMetal);
          track.position.y = 0.005;
          const knob = new THREE.Mesh(new THREE.BoxGeometry(0.026, STYLE_HEIGHT.slide - 0.01, 0.03), knobMat);
          knob.position.y = 0.01 + (STYLE_HEIGHT.slide - 0.01) / 2;
          pivot.add(track, knob);
          poseOn = (on) => { knob.position.x = on ? 0.026 : -0.026; };
          break;
        }
        default: {
          const lever = new THREE.Group();
          const socket = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.036, 0.02, 12), darkMetal);
          socket.position.y = 0.01;
          const shaftLen = style === 'guarded' ? 0.055 : STYLE_HEIGHT.bat - 0.01;
          const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, shaftLen, 8), metal);
          shaft.position.y = shaftLen / 2;
          const tip = new THREE.Mesh(new THREE.SphereGeometry(0.02, 10, 8), knobMat);
          tip.position.y = shaftLen + 0.004;
          lever.add(shaft, tip);
          pivot.add(socket, lever);
          let setGuard: (on: boolean) => void = () => undefined;
          if (style === 'guarded' || guarded) {
            const hinge = new THREE.Group();
            hinge.position.set(-0.04, 0.012, 0);
            const lid = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.006, 0.06), guardMat);
            lid.position.set(0.0425, 0.066, 0);
            const wall = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.066, 0.004), guardMat);
            wall.position.set(0.0425, 0.033, 0.03);
            const wall2 = wall.clone();
            wall2.position.z = -0.03;
            hinge.add(lid, wall, wall2);
            pivot.add(hinge);
            setGuard = (on) => { hinge.rotation.z = on ? 1.35 : 0; };
          }
          poseOn = (on) => { lever.rotation.z = on ? 0.55 : -0.55; setGuard(on); };
        }
      }

      const ledOnly = this.ledApply(ledMat, look);
      const applyState = (on: boolean): void => { poseOn(on); ledOnly(on); };
      applyState(false);

      const labelMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.094, 0.036),
        new THREE.MeshBasicMaterial({ map: this.makeLabelTexture(spec.en, spec.zh), transparent: true }),
      );
      labelMesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
        new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0),
      ));
      labelMesh.position.set(-0.03, top + 0.0015, 0);
      base.add(labelMesh);

      this.register(
        placements.get(spec.id)!, base, applyState, ledMat,
        new THREE.Vector3(0.005, -0.003, 0),
      );
      group.add(this.wrap(base));
    });
    return group;
  }

  private disposeGroup(group: THREE.Group): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh && !(object as THREE.LineSegments).isLineSegments) return;
      geometries.add(mesh.geometry);
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
        .forEach((m) => materials.add(m));
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => {
      (m as THREE.MeshBasicMaterial).map?.dispose();
      m.dispose();
    });
    group.removeFromParent();
  }

  // ------------------------------------------------------------------- state

  private setState(id: string, on: boolean): void {
    const control = this.controls.get(id);
    if (!control || control.state === on) return;
    control.state = on;
    control.applyState(on);
  }

  private syncStatesFromDom(): void {
    this.setState('AUTO', document.body.dataset.autopilot === 'true');
    this.setState('GEAR', document.body.dataset.gearDown === 'true');
    this.setState('CANOPY', document.body.dataset.canopyOpen === 'true');
    this.setState('RADAR', this.radarPower);
    this.setState('NAV', document.body.dataset.showNav === '1' || document.body.dataset.showMap === '1');
    this.setState('APPROACH', this.approachActive);
    this.setState('ILS', this.approachActive);
  }

  private syncSoftkeyLeds(): void {
    for (const [id, page] of Object.entries(SOFTKEY_PAGES)) {
      if (MFD_RIGHT_PAGES.includes(page)) this.setState(id, page === this.currentRightPage);
      else this.setState(id, page === this.currentLeftPage);
    }
  }

  private onAutopilotState = (event: Event): void => {
    this.autopilotEnabled = Boolean((event as CustomEvent<{ enabled?: boolean }>).detail?.enabled);
    this.setState('AUTO', this.autopilotEnabled);
  };
  private onGearState = (event: Event): void => {
    this.setState('GEAR', Boolean((event as CustomEvent<{ down?: boolean }>).detail?.down));
  };
  private onCanopyState = (event: Event): void => {
    this.setState('CANOPY', Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open));
  };
  private onApproachState = (event: Event): void => {
    this.approachActive = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
    this.setState('APPROACH', this.approachActive);
    this.setState('ILS', this.approachActive);
  };
  private onLockState = (event: Event): void => {
    const phase = (event as CustomEvent<{ phase?: string }>).detail?.phase;
    this.setState('LOCK', phase === 'locked' || phase === 'acquiring');
  };
  private onPanelToggle = (): void => {
    this.setState('NAV', document.body.dataset.showNav === '1' || document.body.dataset.showMap === '1');
  };
  private onMfdPage = (event: Event): void => {
    const page = (event as CustomEvent<{ page?: MfdPage }>).detail?.page;
    if (page && MFD_RIGHT_PAGES.includes(page)) {
      this.currentRightPage = page;
      this.syncSoftkeyLeds();
    } else if (page === 'map' || page === 'pod') {
      this.currentLeftPage = page;
      this.syncSoftkeyLeds();
    }
  };
  private onHighlight = (event: Event): void => {
    const raw = (event as CustomEvent<{ id?: string | null }>).detail?.id;
    const aliases: Record<string, string> = {
      WPT: 'WAYPOINT', FIELD: 'AIRFIELD', APP: 'APPROACH', 'G/A': 'GA',
    };
    const id = typeof raw === 'string' ? (aliases[raw] ?? raw) : null;
    this.highlightId = id && this.controls.has(id) ? id : null;
    this.refreshFrames();
  };
  private onFlightStart = (): void => {
    this.approachActive = false;
    this.currentRightPage = 'radar';
    this.currentLeftPage = 'map';
    this.syncSoftkeyLeds();
    this.syncStatesFromDom();
  };
  private onAircraft = (event: Event): void => {
    const key = String((event as CustomEvent<string>).detail ?? '');
    const old = this.group;
    this.hover = null;
    this.group = this.buildAll(key);
    this.disposeGroup(old);
    this.aircraftView.setCockpitControls([this.group]);
    this.syncStatesFromDom();
    this.refreshFrames();
  };
  private onThrottleState = (event: Event): void => {
    const value = (event as CustomEvent<{ value?: number }>).detail?.value;
    if (typeof value === 'number') this.setThrottleVisual(value);
  };

  private setThrottleVisual(value: number): void {
    if (!this.throttleHandle) return;
    const safe = THREE.MathUtils.clamp(Number.isFinite(value) ? value : 0.5, 0, 1);
    const travel = layoutFor('').throttle.travel;
    this.throttleHandle.position.x = -travel / 2 + safe * travel;
  }

  // ------------------------------------------------------------------ actions

  private announce(control: RuntimeControl): void {
    window.dispatchEvent(new CustomEvent('cfs:sound', {
      detail: { name: control.spec.sound, variant: control.spec.id },
    }));
    window.dispatchEvent(new CustomEvent('cfs:cockpit-control', {
      detail: { id: control.spec.id, action: control.spec.action },
    }));
    window.dispatchEvent(new CustomEvent('cfs:cockpit-interacted', {
      detail: { id: control.spec.id },
    }));
    this.lastInteractAt = performance.now();
  }

  private pressAnimation(control: RuntimeControl): void {
    control.group.position.copy(control.basePosition).add(control.pressOffset);
    window.setTimeout(() => {
      control.group.position.copy(control.basePosition);
    }, 140);
  }

  /** Run the control's function through the existing events / hidden DOM. */
  private runAction(id: string): void {
    switch (id) {
      case 'AUTO': window.dispatchEvent(new Event('cfs:autopilot-toggle')); break;
      case 'GEAR': window.dispatchEvent(new Event('cfs:gear-toggle')); break;
      case 'CANOPY': window.dispatchEvent(new Event('cfs:canopy-toggle')); break;
      case 'WAYPOINT': clickDom('#nav-next'); break;
      case 'AIRFIELD': clickDom('#nav-site'); break;
      case 'APPROACH': clickDom('#landing-guide-toggle'); break;
      case 'RADAR': {
        this.radarPower = !this.radarPower;
        window.dispatchEvent(new CustomEvent('cfs:radar-power', { detail: { on: this.radarPower } }));
        window.dispatchEvent(new CustomEvent('cfs:panel-set', { detail: { panel: 'radar', on: this.radarPower } }));
        if (this.radarPower) {
          window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page: 'radar' } }));
        }
        this.setState('RADAR', this.radarPower);
        break;
      }
      case 'NAV': {
        const on = !(document.body.dataset.showNav === '1' || document.body.dataset.showMap === '1');
        window.dispatchEvent(new CustomEvent('cfs:panel-set', { detail: { panel: 'nav', on } }));
        window.dispatchEvent(new CustomEvent('cfs:panel-set', { detail: { panel: 'map', on } }));
        if (on) window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page: 'map' } }));
        this.setState('NAV', on);
        break;
      }
      case 'WPN': window.dispatchEvent(new Event('cfs:weapon-cycle')); break;
      case 'TGT': window.dispatchEvent(new Event('cfs:cycle-target')); break;
      case 'LOCK': {
        clickDom('#focus-state');
        const control = this.controls.get('LOCK');
        if (control) this.setState('LOCK', !control.state);
        break;
      }
      case 'FIRE': window.dispatchEvent(new Event('cfs:missile-launch')); break;
      case 'GUN': window.dispatchEvent(new Event('cfs:cannon-trigger')); break;
      case 'CHAFF':
        window.dispatchEvent(new CustomEvent('cfs:countermeasure-request', { detail: { kind: 'chaff' } }));
        break;
      case 'FLARE':
        window.dispatchEvent(new CustomEvent('cfs:countermeasure-request', { detail: { kind: 'flare' } }));
        break;
      case 'ILS': {
        if (!this.approachActive) clickDom('#landing-guide-toggle');
        window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page: 'ils' } }));
        break;
      }
      case 'GA': {
        if (this.autopilotEnabled) window.dispatchEvent(new Event('cfs:autopilot-toggle'));
        window.dispatchEvent(new CustomEvent('cfs:throttle-set', { detail: { value: 0.85 } }));
        window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page: 'ils' } }));
        break;
      }
      case 'JAM': case 'SCAN': case 'LINK': case 'LASER': case 'ZOOM': case 'JETTISON':
        window.dispatchEvent(new CustomEvent('cfs:pod-action', { detail: { action: id.toLowerCase() } }));
        if (id === 'LASER' || id === 'ZOOM') {
          window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page: 'pod' } }));
        }
        break;
      case 'HMD': window.dispatchEvent(new Event('cfs:helmet-toggle')); break;
      case 'PAGE': {
        const index = MFD_RIGHT_PAGES.indexOf(this.currentRightPage);
        const page = MFD_RIGHT_PAGES[(index + 1) % MFD_RIGHT_PAGES.length];
        window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page } }));
        break;
      }
      default: {
        const page = SOFTKEY_PAGES[id];
        if (page) window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page } }));
      }
    }
  }

  private activate(control: RuntimeControl): void {
    if (control.spec.kind === 'knob') {
      this.stepKnob(control, 1, false);
    } else {
      this.runAction(control.spec.id);
    }
    this.pressAnimation(control);
    if (control.spec.toggle) {
      if (!STATE_SYNCED.has(control.spec.id)) {
        control.state = !control.state;
        control.applyState(control.state);
      }
    } else if (control.spec.kind !== 'knob' && control.spec.kind !== 'throttle') {
      control.applyState(true);
      window.setTimeout(() => control.applyState(control.state), 220);
    }
    this.announce(control);
  }

  // -------------------------------------------------------------------- knobs

  private readKnob(control: RuntimeControl): number {
    const knob = control.knob!;
    const input = document.querySelector<HTMLInputElement>(`#${knob.inputId}`);
    const value = input ? Number(input.value) : Number.NaN;
    return Number.isFinite(value) ? value : knob.fallback;
  }

  private writeKnob(control: RuntimeControl, value: number): void {
    const knob = control.knob!;
    const input = document.querySelector<HTMLInputElement>(`#${knob.inputId}`);
    if (input) {
      input.value = String(value);
      input.dispatchEvent(new Event('input'));
    } else if (control.spec.id === 'AP-ALT') {
      window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { targetAltitude: value } }));
    } else if (control.spec.id === 'AP-HDG') {
      window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { targetHeading: value * Math.PI / 180 } }));
    } else if (control.spec.id === 'AP-THR') {
      window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { throttle: value / 100 } }));
    } else if (control.spec.id === 'RNG') {
      window.dispatchEvent(new CustomEvent('cfs:target-display-config', { detail: { rangeKm: value } }));
    } else if (control.spec.id === 'SENS') {
      window.dispatchEvent(new CustomEvent('cfs:target-display-config', { detail: { sensitivity: value / 100 } }));
    }
    this.syncKnobMarker(control);
  }

  private syncKnobMarker(control: RuntimeControl): void {
    const knob = control.knob;
    if (!knob) return;
    const angle = knobAngle(this.readKnob(control), knob.min, knob.max) * Math.PI / 180;
    if (knob.axis === 'x') knob.marker.rotation.x = angle;
    else knob.marker.rotation.y = -angle;
  }

  private stepKnob(control: RuntimeControl, direction: 1 | -1, announce: boolean): void {
    const knob = control.knob!;
    const current = this.readKnob(control);
    const next = knobStep(current, direction, knob.min, knob.max, knob.step, knob.wrap);
    if (next === current) return;
    this.writeKnob(control, next);
    if (announce) {
      this.pressAnimation(control);
      this.announce(control);
    }
  }

  // ------------------------------------------------------------------ pointer

  private get locked(): boolean {
    return document.pointerLockElement === this.host;
  }

  private get flying(): boolean {
    return document.body.dataset.mode === 'flying';
  }

  private pickAt(clientX: number, clientY: number): { control: RuntimeControl | null; mfdLabel: string | null } {
    const ndc = aimNdc(this.locked, clientX, clientY, this.host.getBoundingClientRect());
    if (!ndc) return { control: null, mfdLabel: null };
    const control = this.aircraftView.pickCockpitControlAt(ndc) as RuntimeControl | null;
    return {
      control,
      mfdLabel: control ? null : this.aircraftView.describeMfdAt(ndc),
    };
  }

  private refreshFrames(): void {
    for (const control of this.controls.values()) {
      control.frame.visible = control === this.hover || control.spec.id === this.highlightId;
      if (control.spec.id !== this.highlightId) {
        control.frameMat.opacity = 0.95;
        control.frame.scale.setScalar(1);
      }
    }
    const label = this.hover
      ? `${this.hover.spec.en} · ${this.hover.spec.zh}`
      : this.hoverMfdLabel;
    if (label && this.flying) {
      this.tag.textContent = label;
      this.tag.classList.add('on');
      if (!this.locked && this.lastPointer) {
        this.tag.style.left = `${this.lastPointer.x}px`;
        this.tag.style.top = `${this.lastPointer.y + 22}px`;
      } else {
        this.tag.style.left = '50%';
        this.tag.style.top = 'calc(50% + 20px)';
      }
    } else {
      this.tag.classList.remove('on');
    }
    this.host.style.cursor = !this.locked && this.hover ? 'pointer' : '';
  }

  private setHover(control: RuntimeControl | null, mfdLabel: string | null): void {
    this.hover = control;
    this.hoverMfdLabel = mfdLabel;
    this.refreshFrames();
  }

  private updateHover(clientX: number, clientY: number): void {
    if (!this.flying) {
      this.setHover(null, null);
      return;
    }
    const { control, mfdLabel } = this.pickAt(clientX, clientY);
    this.setHover(control, mfdLabel);
  }

  private tick = (): void => {
    if (!this.flying) {
      if (this.hover || this.hoverMfdLabel) this.setHover(null, null);
      return;
    }
    if (this.locked) this.updateHover(0, 0);
    const highlighted = this.highlightId ? this.controls.get(this.highlightId) : null;
    if (highlighted) {
      highlighted.frame.visible = true;
      highlighted.frameMat.opacity = 0.45 + 0.55 * Math.abs(Math.sin(performance.now() / 220));
      highlighted.frame.scale.setScalar(1 + 0.05 * Math.sin(performance.now() / 220));
    }
    for (const control of this.controls.values()) {
      if (control.knob) this.syncKnobMarker(control);
    }
  };

  private onLockChange = (): void => {
    if (this.locked) this.updateHover(0, 0);
    else this.setHover(null, null);
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.flying || event.button > 0) return;
    this.lastPointer = { x: event.clientX, y: event.clientY };
    const { control, mfdLabel } = this.pickAt(event.clientX, event.clientY);
    if (!control && !mfdLabel) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.lastInteractAt = performance.now();
    window.dispatchEvent(new CustomEvent('cfs:cockpit-interacted', {
      detail: { id: control?.spec.id ?? 'MFD' },
    }));
    this.setHover(control, mfdLabel);

    if (control?.spec.kind === 'throttle') {
      const current = Number(document.body.dataset.throttle ?? 0.5);
      this.activeThrottle = {
        pointerId: event.pointerId,
        lastY: event.clientY,
        value: THREE.MathUtils.clamp(Number.isFinite(current) ? current : 0.5, 0, 1),
      };
      this.host.setPointerCapture(event.pointerId);
      return;
    }
    if (control?.spec.kind === 'knob') {
      this.activeKnob = {
        pointerId: event.pointerId,
        control,
        startY: event.clientY,
        startValue: this.readKnob(control),
        moved: false,
      };
      this.host.setPointerCapture(event.pointerId);
      return;
    }
    if (event.pointerType === 'touch' || event.pointerType === 'pen') {
      this.pendingTap = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
        control,
        mfd: !control,
        cancelled: false,
      };
      return;
    }
    if (control) this.activate(control);
    else this.activateMfd(event.clientX, event.clientY);
  };

  private activateMfd(clientX: number, clientY: number): void {
    const ndc = aimNdc(this.locked, clientX, clientY, this.host.getBoundingClientRect());
    if (ndc && this.aircraftView.handleMfdAt(ndc)) {
      window.dispatchEvent(new CustomEvent('cfs:sound', {
        detail: { name: 'mfd-beep', variant: 'MFD' },
      }));
      window.dispatchEvent(new CustomEvent('cfs:cockpit-control', {
        detail: { id: 'MFD', action: '點按 MFD 玻璃切頁／功能' },
      }));
      this.lastInteractAt = performance.now();
    }
  }

  private onPointerMove = (event: PointerEvent): void => {
    this.lastPointer = { x: event.clientX, y: event.clientY };
    const throttle = this.activeThrottle;
    if (throttle && event.pointerId === throttle.pointerId) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const delta = this.locked ? -event.movementY : throttle.lastY - event.clientY;
      throttle.lastY = event.clientY;
      throttle.value = THREE.MathUtils.clamp(throttle.value + delta / 150, 0, 1);
      this.setThrottleVisual(throttle.value);
      window.dispatchEvent(new CustomEvent('cfs:throttle-set', { detail: { value: throttle.value } }));
      return;
    }
    const knobDrag = this.activeKnob;
    if (knobDrag && event.pointerId === knobDrag.pointerId) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.locked) {
        // clientY is frozen while locked: accumulate movement into startY.
        knobDrag.startY -= event.movementY;
      }
      if (Math.abs(knobDrag.startY - event.clientY) > 4 || this.locked) knobDrag.moved = true;
      if (knobDrag.moved) {
        const knob = knobDrag.control.knob!;
        const next = knobDragValue(
          knobDrag.startValue, knobDrag.startY, event.clientY,
          knob.min, knob.max, knob.step, knob.wrap,
        );
        if (next !== this.readKnob(knobDrag.control)) {
          this.writeKnob(knobDrag.control, next);
          this.announce(knobDrag.control);
        }
      }
      return;
    }
    if (this.pendingTap && event.pointerId === this.pendingTap.pointerId) {
      if (isDrag(event.clientX - this.pendingTap.x, event.clientY - this.pendingTap.y)) {
        this.pendingTap.cancelled = true;
      }
      return;
    }
    const now = performance.now();
    if (now - this.lastHoverAt < 40) return;
    this.lastHoverAt = now;
    if (event.pointerType === 'mouse' || this.locked) {
      this.updateHover(event.clientX, event.clientY);
    }
  };

  private onPointerEnd = (event: PointerEvent): void => {
    if (this.activeThrottle?.pointerId === event.pointerId) {
      this.activeThrottle = null;
      this.lastInteractAt = performance.now();
      return;
    }
    const knobDrag = this.activeKnob;
    if (knobDrag && knobDrag.pointerId === event.pointerId) {
      this.activeKnob = null;
      this.lastInteractAt = performance.now();
      if (!knobDrag.moved && event.type === 'pointerup') {
        this.pressAnimation(knobDrag.control);
        this.stepKnob(knobDrag.control, 1, false);
        this.announce(knobDrag.control);
      }
      return;
    }
    const tap = this.pendingTap;
    if (tap && tap.pointerId === event.pointerId) {
      this.pendingTap = null;
      this.lastInteractAt = performance.now();
      if (event.type !== 'pointerup' || tap.cancelled) return;
      const sample = {
        dx: event.clientX - tap.x,
        dy: event.clientY - tap.y,
        dtMs: performance.now() - tap.at,
        pointerType: event.pointerType,
      };
      if (!isTap(sample)) return;
      if (tap.control) this.activate(tap.control);
      else if (tap.mfd) this.activateMfd(tap.x, tap.y);
    }
  };

  private onClickCapture = (event: MouseEvent): void => {
    if (shouldSuppressClick(this.lastInteractAt, performance.now())) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  private onWheel = (event: WheelEvent): void => {
    if (!this.flying) return;
    const { control } = this.pickAt(event.clientX, event.clientY);
    if (!control || control.spec.kind !== 'knob') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.setHover(control, null);
    this.stepKnob(control, event.deltaY < 0 ? 1 : -1, true);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.code !== 'KeyE' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!this.flying) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    const { control, mfdLabel } = this.locked
      ? this.pickAt(0, 0)
      : { control: this.hover, mfdLabel: this.hoverMfdLabel };
    if (!control && !mfdLabel) return;
    if (control?.spec.kind === 'throttle') return;
    event.preventDefault();
    if (control) this.activate(control);
    else this.activateMfd(0, 0);
  };

  dispose(): void {
    window.clearInterval(this.tickTimer);
    this.host.removeEventListener('pointerdown', this.onPointerDown, true);
    this.host.removeEventListener('pointermove', this.onPointerMove, true);
    this.host.removeEventListener('pointerup', this.onPointerEnd, true);
    this.host.removeEventListener('pointercancel', this.onPointerEnd, true);
    this.host.removeEventListener('click', this.onClickCapture, true);
    this.host.removeEventListener('wheel', this.onWheel, true);
    window.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('pointerlockchange', this.onLockChange);
    window.removeEventListener('cfs:throttle-state', this.onThrottleState);
    window.removeEventListener('cfs:aircraft', this.onAircraft);
    window.removeEventListener('cfs:autopilot-state', this.onAutopilotState);
    window.removeEventListener('cfs:gear-state', this.onGearState);
    window.removeEventListener('cfs:canopy-state', this.onCanopyState);
    window.removeEventListener('cfs:landing-approach-state', this.onApproachState);
    window.removeEventListener('cfs:radar-lock-state', this.onLockState);
    window.removeEventListener('cfs:panel-toggle', this.onPanelToggle);
    window.removeEventListener('cfs:mfd-page', this.onMfdPage);
    window.removeEventListener('cfs:cockpit-highlight', this.onHighlight);
    window.removeEventListener('cfs:flight-start', this.onFlightStart);
    this.style.remove();
    this.tag.remove();
    this.disposeGroup(this.group);
  }
}
