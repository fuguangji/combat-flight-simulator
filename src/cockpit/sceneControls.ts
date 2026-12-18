import * as THREE from 'three';
import type { AircraftView } from './aircraftView';
import { FLIGHT_SWITCHES, STYLE_HEIGHT, SWITCH_BANK, switchLookFor, switchZ, type ResolvedSwitchLook } from './switchDesign';
import { layoutFor } from './layout';

type Control = {
  label: string;
  action: () => void;
  toggle?: boolean;
  /** Moves the lever / lid / LED to the ON or OFF pose. */
  apply?: (on: boolean) => void;
  state?: boolean;
  kind?: 'throttle';
};

const click = (selector: string): void => {
  document.querySelector<HTMLElement>(selector)?.click();
};

/** Compact physical toggle switches. Flight axes remain keyboard/touch controls, not 3D buttons. */
export class CockpitSceneControls {
  private readonly groups: THREE.Group[] = [];
  private readonly style = document.createElement('style');
  private throttleHandle: THREE.Group | null = null;
  private activeThrottle: { pointerId: number; startY: number; startValue: number } | null = null;

  private bank: THREE.Group;
  private centerColumn: THREE.Group;
  private controls: Control[] = [];
  private apAltitude = 3000;
  private apHeading = 0;
  private apThrottleIndex = 1;

  constructor(private readonly host: HTMLElement, private readonly aircraftView: AircraftView, aircraftKey = '') {
    this.bank = this.buildBank(aircraftKey);
    this.centerColumn = this.createCenterColumn(aircraftKey);
    this.groups.push(this.bank, this.centerColumn);
    const throttle = this.createThrottleLever();
    this.groups.push(throttle);
    window.addEventListener('cfs:throttle-state', this.onThrottleState);
    window.addEventListener('cfs:aircraft', this.onAircraft);
    window.addEventListener('cfs:autopilot-state', this.onAutopilotState);
    this.aircraftView.setCockpitControls(this.groups);
    this.host.addEventListener('pointerdown', this.onPointerDown, true);
    this.host.addEventListener('pointermove', this.onPointerMove);
    this.host.addEventListener('pointerup', this.onPointerEnd);
    this.host.addEventListener('pointercancel', this.onPointerEnd);
    window.addEventListener('cfs:touch-mode', this.onTouchMode);
    this.onTouchMode();
    this.style.dataset.cfs3dControls = 'true';
    this.style.textContent = `
      /* Flight telemetry belongs on the aircraft MFDs. Only mobile flight controls stay floating. */
      body[data-mode="flying"] #cockpit-shell,
      body[data-mode="flying"] #navigation-display,
      body[data-mode="flying"] #contact-status,
      body[data-mode="flying"] #landing-guidance-ui,
      body[data-mode="flying"] #panel-toggles,
      body[data-mode="flying"] #status,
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
      body[data-mode="flying"] #tutorial-next,
      body[data-mode="crashed"] #tutorial-next { display:none !important; }
      body[data-mode="flying"][data-pointer-locked="true"] #help { opacity:.18; }
    `;

    document.head.append(this.style);
  }

  private createThrottleLever(): THREE.Group {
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
    grip.userData.control = { label: 'THROTTLE', action: () => undefined, kind: 'throttle' } satisfies Control;
    stem.userData.control = grip.userData.control;
    handle.add(stem, grip);
    group.add(handle);
    this.throttleHandle = handle;
    this.setThrottleVisual(Number(document.body.dataset.throttle ?? 0.5));
    return group;
  }

  /** Centre column: autopilot knobs + round dials, all inside the layout envelope. */
  private createCenterColumn(aircraftKey: string): THREE.Group {
    const layout = layoutFor(aircraftKey);
    const look = switchLookFor(aircraftKey);
    const group = new THREE.Group();
    group.name = 'cockpit-center-column';
    const knobMat = new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 });
    const accentMat = new THREE.MeshStandardMaterial({
      color: look.accent, emissive: look.accent, emissiveIntensity: 0.55, metalness: 0.2, roughness: 0.4,
    });
    const labels = ['AP ALT', 'AP HDG', 'AP THR'];
    const actions = [
      () => {
        this.apAltitude = this.apAltitude >= 8000 ? 1000 : this.apAltitude + 500;
        window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { targetAltitude: this.apAltitude } }));
      },
      () => {
        this.apHeading = (this.apHeading + Math.PI / 6) % (Math.PI * 2);
        window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { targetHeading: this.apHeading } }));
      },
      () => {
        const values = [0.4, 0.55, 0.7, 0.85];
        this.apThrottleIndex = (this.apThrottleIndex + 1) % values.length;
        window.dispatchEvent(new CustomEvent('cfs:autopilot-config', { detail: { throttle: values[this.apThrottleIndex] } }));
      },
    ];
    layout.knobs.forEach((knob, index) => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(knob.radius, knob.radius, 0.04, 20), knobMat);
      mesh.rotation.z = Math.PI / 2;
      mesh.position.set(...knob.center);
      mesh.name = `ap-knob-${index}`;
      const marker = new THREE.Mesh(new THREE.BoxGeometry(0.006, knob.radius * 0.9, 0.008), accentMat);
      marker.position.set(knob.center[0] - 0.022, knob.center[1] + knob.radius * 0.45, knob.center[2]);
      const control: Control = { label: labels[index], action: actions[index] };
      mesh.userData.control = control;
      marker.userData.control = control;
      group.add(mesh, marker);
    });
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

  private setThrottleVisual(value: number): void {
    if (!this.throttleHandle) return;
    const safe = THREE.MathUtils.clamp(Number.isFinite(value) ? value : 0.5, 0, 1);
    const travel = layoutFor('').throttle.travel;
    this.throttleHandle.position.x = -travel / 2 + safe * travel;
  }

  private onThrottleState = (event: Event): void => {
    const value = (event as CustomEvent<{ value?: number }>).detail?.value;
    if (typeof value === 'number') this.setThrottleVisual(value);
  };

  private onPointerMove = (event: PointerEvent): void => {
    const drag = this.activeThrottle;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const value = THREE.MathUtils.clamp(drag.startValue + (drag.startY - event.clientY) / 150, 0, 1);
    this.setThrottleVisual(value);
    window.dispatchEvent(new CustomEvent('cfs:throttle-set', { detail: { value } }));
  };

  private onPointerEnd = (event: PointerEvent): void => {
    if (this.activeThrottle?.pointerId === event.pointerId) this.activeThrottle = null;
  };

  /** Only flight switches live on the panel (no pause / view-centre / weapon buttons). */
  private buildBank(aircraftKey: string): THREE.Group {
    const actions: Record<string, () => void> = {
      AUTO: () => window.dispatchEvent(new Event('cfs:autopilot-toggle')),
      GEAR: () => window.dispatchEvent(new Event('cfs:gear-toggle')),
      CANOPY: () => window.dispatchEvent(new Event('cfs:canopy-toggle')),
      WAYPOINT: () => click('#nav-next'),
      AIRFIELD: () => click('#nav-site'),
      APPROACH: () => click('#landing-guide-toggle'),
    };
    this.controls = FLIGHT_SWITCHES.map((spec) => ({
      label: spec.id,
      action: actions[spec.id] ?? (() => undefined),
      toggle: spec.toggle,
    }));
    return this.createSwitchBank(this.controls, switchLookFor(aircraftKey));
  }

  private onAircraft = (event: Event): void => {
    const key = String((event as CustomEvent<string>).detail ?? '');
    const old = this.bank;
    const oldCenter = this.centerColumn;
    this.bank = this.buildBank(key);
    this.centerColumn = this.createCenterColumn(key);
    this.groups[0] = this.bank;
    this.groups[1] = this.centerColumn;
    this.disposeGroup(old);
    this.disposeGroup(oldCenter);
    this.aircraftView.setCockpitControls(this.groups);
  };

  private onAutopilotState = (event: Event): void => {
    const enabled = Boolean((event as CustomEvent<{ enabled?: boolean }>).detail?.enabled);
    const control = this.controls.find((c) => c.label === 'AUTO');
    if (control && control.state !== enabled) {
      control.state = enabled;
      control.apply?.(enabled);
    }
  };

  private createSwitchBank(controls: Control[], look: ResolvedSwitchLook): THREE.Group {
    const group = new THREE.Group();
    group.name = 'cockpit-physical-switches';
    // Absolute body-frame coordinates from the shared layout; the group attaches
    // to the model root so panel rotation can never shift the bank.
    const localY = SWITCH_BANK.plateY;
    const plateMat = new THREE.MeshStandardMaterial({ color: look.plate, metalness: 0.7, roughness: 0.36 });
    const metal = new THREE.MeshStandardMaterial({ color: 0xc3cbc5, metalness: 0.9, roughness: 0.22 });
    const darkMetal = new THREE.MeshStandardMaterial({ color: 0x59665f, metalness: 0.82, roughness: 0.28 });
    const knobMat = new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 });
    const guardMat = new THREE.MeshStandardMaterial({ color: 0xb3402f, metalness: 0.25, roughness: 0.5, transparent: true, opacity: 0.82 });

    // Mounting rail under the whole bank so the switches read as fixed to the panel.
    const zs = switchZ(controls.length, look.pitch);
    const railWidth = (zs[zs.length - 1] - zs[0]) + SWITCH_BANK.plateWidth + 0.06;
    const rail = new THREE.Mesh(new THREE.BoxGeometry(SWITCH_BANK.plateDepth + 0.04, 0.03, railWidth), new THREE.MeshStandardMaterial({ color: look.trim, metalness: 0.6, roughness: 0.45 }));
    rail.position.set(SWITCH_BANK.plateX, localY - 0.045, 0);
    group.add(rail);

    controls.forEach((control, index) => {
      const spec = FLIGHT_SWITCHES[index];
      const base = new THREE.Group();
      base.name = `toggle-${control.label.toLowerCase()}`;
      base.position.set(SWITCH_BANK.plateX, localY, zs[index]);
      // Tip the plate toward the pilot (+rotation about Z lifts the forward edge) so labels read face-on.
      base.rotation.z = SWITCH_BANK.tilt;

      const plate = new THREE.Mesh(new THREE.BoxGeometry(SWITCH_BANK.plateDepth, SWITCH_BANK.plateHeight, SWITCH_BANK.plateWidth), plateMat);
      base.add(plate);
      const hit: THREE.Object3D[] = [plate];
      const top = SWITCH_BANK.plateHeight / 2;
      const pivot = new THREE.Group();
      pivot.position.set(0.028, top, 0);
      base.add(pivot);

      const ledMat = new THREE.MeshStandardMaterial({ color: 0x1a1f1c, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.2, roughness: 0.4 });
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.009, 10, 8), ledMat);
      led.position.set(-0.048, top + 0.004, 0.036);
      base.add(led);
      hit.push(led);

      let poseOn: (on: boolean) => void;
      const guarded = look.guarded.includes(control.label);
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
          hit.push(blade, grip);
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
          hit.push(body, edge, lugs);
          poseOn = (on) => { rocker.rotation.z = on ? -0.3 : 0.3; };
          break;
        }
        case 'slide': {
          const track = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.01, 0.034), darkMetal);
          track.position.y = 0.005;
          const knob = new THREE.Mesh(new THREE.BoxGeometry(0.026, STYLE_HEIGHT.slide - 0.01, 0.03), knobMat);
          knob.position.y = 0.01 + (STYLE_HEIGHT.slide - 0.01) / 2;
          pivot.add(track, knob);
          hit.push(track, knob);
          poseOn = (on) => { knob.position.x = on ? 0.026 : -0.026; };
          break;
        }
        default: { // 'bat' and 'guarded'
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
          hit.push(socket, shaft, tip);
          let setGuard: (on: boolean) => void = () => undefined;
          if (style === 'guarded' || guarded) {
            // Flip-up guard hinged on the side nearest the pilot; opens when the switch is ON.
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
            hit.push(lid, wall, wall2);
            setGuard = (on) => { hinge.rotation.z = on ? 1.35 : 0; };
          }
          poseOn = (on) => { lever.rotation.z = on ? 0.55 : -0.55; setGuard(on); };
        }
      }

      control.apply = (on) => {
        poseOn(on);
        ledMat.emissive.setHex(on ? look.accent : 0x000000);
        ledMat.emissiveIntensity = on ? 1.6 : 0;
        ledMat.color.setHex(on ? look.accent : 0x1a1f1c);
      };
      control.apply(false);

      // Fine white bilingual lettering, laid flat on the plate toward the pilot (text up = forward).
      const labelMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.094, 0.036),
        new THREE.MeshBasicMaterial({ map: this.makeLabelTexture(spec.en, spec.zh), transparent: true }),
      );
      labelMesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)));
      labelMesh.position.set(-0.03, top + 0.0015, 0);
      base.add(labelMesh);
      hit.push(labelMesh);
      for (const object of hit) object.userData.control = control;
      group.add(base);
    });
    return group;
  }

  private makeLabelTexture(en: string, zh: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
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
    context.font = '600 34px ui-sans-serif, "Noto Sans TC", sans-serif';
    context.fillText(en, canvas.width / 2, 33, 236);
    context.font = '300 26px "Noto Sans TC", ui-sans-serif, sans-serif';
    context.fillText(zh, canvas.width / 2, 68, 236);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  private disposeGroup(group: THREE.Group): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      geometries.add(mesh.geometry);
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((m) => materials.add(m));
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => {
      (m as THREE.MeshBasicMaterial).map?.dispose();
      m.dispose();
    });
    group.removeFromParent();
  }


  private onTouchMode = (): void => {
    // System and MFD selectors remain physical 3D switches on phones too.
    this.groups.forEach((group) => { group.visible = true; });
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (document.body.dataset.mode !== 'flying') return;
    const control = this.aircraftView.pickCockpitControl(event.clientX, event.clientY) as Control | null;
    if (!control) {
      if (this.aircraftView.handleMfdPointer(event.clientX, event.clientY)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (control.kind === 'throttle') {
      const current = Number(document.body.dataset.throttle ?? 0.5);
      this.activeThrottle = { pointerId: event.pointerId, startY: event.clientY, startValue: THREE.MathUtils.clamp(current, 0, 1) };
      this.host.setPointerCapture(event.pointerId);
      return;
    }
    control.action();
    if (control.toggle) {
      control.state = !control.state;
      control.apply?.(control.state);
    } else {
      // momentary switch: LED blinks while the action runs
      control.apply?.(true);
      window.setTimeout(() => control.apply?.(false), 220);
    }
  };

  dispose(): void {
    this.host.removeEventListener('pointerdown', this.onPointerDown, true);
    this.host.removeEventListener('pointermove', this.onPointerMove);
    this.host.removeEventListener('pointerup', this.onPointerEnd);
    this.host.removeEventListener('pointercancel', this.onPointerEnd);
    window.removeEventListener('cfs:throttle-state', this.onThrottleState);
    window.removeEventListener('cfs:aircraft', this.onAircraft);
    window.removeEventListener('cfs:autopilot-state', this.onAutopilotState);
    window.removeEventListener('cfs:touch-mode', this.onTouchMode);
    this.style.remove();
    this.groups.forEach((group) => this.disposeGroup(group));
  }
}
