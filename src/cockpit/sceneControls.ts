import * as THREE from 'three';
import type { AircraftView } from './aircraftView';

type Control = {
  label: string;
  action: () => void;
  toggle?: boolean;
  lever?: THREE.Object3D;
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
  private readonly podTouches = new Map<number, { x: number; y: number }>();
  private podPinchDistance = 0;

  constructor(private readonly host: HTMLElement, private readonly aircraftView: AircraftView) {
    this.groups.push(this.createSwitchBank([
      { label: 'PAUSE', action: () => this.tapKey('Escape') },
      { label: 'CENTER', action: () => window.dispatchEvent(new Event('cfs:look-recenter')) },
      { label: 'AUTO', action: () => window.dispatchEvent(new Event('cfs:autopilot-toggle')), toggle: true },
      { label: 'GEAR', action: () => window.dispatchEvent(new Event('cfs:gear-toggle')), toggle: true },
      { label: 'CANOPY', action: () => window.dispatchEvent(new Event('cfs:canopy-toggle')), toggle: true },
      { label: 'WAYPOINT', action: () => click('#nav-next') },
      { label: 'AIRFIELD', action: () => click('#nav-site') },
      { label: 'APPROACH', action: () => click('#landing-guide-toggle'), toggle: true },

    ]));
    const throttle = this.createThrottleLever();
    throttle.userData.cockpitAnchor = 'right';
    this.groups.push(throttle);
    window.addEventListener('cfs:throttle-state', this.onThrottleState);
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
      body[data-mode="flying"] #cockpit-dashboard,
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
    const group = new THREE.Group();
    group.name = 'cockpit-throttle-lever';
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.34, 0.13),
      new THREE.MeshStandardMaterial({ color: 0x1b2922, metalness: 0.62, roughness: 0.4 }),
    );
    group.add(plate);
    const rail = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 0.25, 8),
      new THREE.MeshStandardMaterial({ color: 0x87958c, metalness: 0.86, roughness: 0.25 }),
    );
    rail.position.set(0, 0, 0.078);
    group.add(rail);
    const handle = new THREE.Group();
    handle.name = 'throttle-grip';
    const grip = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.055, 0.07),
      new THREE.MeshStandardMaterial({ color: 0x303b34, metalness: 0.38, roughness: 0.62 }),
    );
    grip.userData.control = { label: 'THROTTLE', action: () => undefined, kind: 'throttle' } satisfies Control;
    handle.add(grip);
    group.add(handle);
    this.throttleHandle = handle;
    this.setThrottleVisual(Number(document.body.dataset.throttle ?? 0.5));
    return group;
  }

  private setThrottleVisual(value: number): void {
    if (!this.throttleHandle) return;
    const safe = THREE.MathUtils.clamp(Number.isFinite(value) ? value : 0.5, 0, 1);
    this.throttleHandle.position.y = -0.12 + safe * 0.24;
  }

  private onThrottleState = (event: Event): void => {
    const value = (event as CustomEvent<{ value?: number }>).detail?.value;
    if (typeof value === 'number') this.setThrottleVisual(value);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.podTouches.has(event.pointerId)) {
      this.podTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.podTouches.size === 2) {
        const [a, b] = [...this.podTouches.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.podPinchDistance > 0 && distance > 1) this.aircraftView.adjustPodZoom(distance / this.podPinchDistance);
        this.podPinchDistance = distance;
      }
      event.preventDefault();
      return;
    }
    const drag = this.activeThrottle;
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const value = THREE.MathUtils.clamp(drag.startValue + (drag.startY - event.clientY) / 150, 0, 1);
    this.setThrottleVisual(value);
    window.dispatchEvent(new CustomEvent('cfs:throttle-set', { detail: { value } }));
  };

  private onPointerEnd = (event: PointerEvent): void => {
    if (this.activeThrottle?.pointerId === event.pointerId) this.activeThrottle = null;
    if (this.podTouches.delete(event.pointerId)) { this.podPinchDistance = 0; if (this.podTouches.size === 1) this.podTouches.clear(); }
  };

  private createSwitchBank(controls: Control[]): THREE.Group {
    const group = new THREE.Group();
    group.name = 'cockpit-physical-switches';
    group.userData.cockpitAnchor = 'dashboard';
    const columns = 4;
    controls.forEach((control, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const base = new THREE.Group();
      base.name = `toggle-${control.label.toLowerCase()}`;
      base.position.set(-0.018, 0.105 - row * 0.15, (col - 1.5) * 0.25);

      const plate = new THREE.Mesh(
        new THREE.BoxGeometry(0.19, 0.035, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x18251f, metalness: 0.72, roughness: 0.34 }),
      );
      plate.position.y = 0;
      base.add(plate);

      const socket = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.04, 0.025, 12),
        new THREE.MeshStandardMaterial({ color: 0x59665f, metalness: 0.82, roughness: 0.28 }),
      );
      socket.position.set(0, 0.025, 0);
      base.add(socket);

      const lever = new THREE.Group();
      lever.position.set(0, 0.035, 0);
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.009, 0.013, 0.085, 8),
        new THREE.MeshStandardMaterial({ color: 0xc3cbc5, metalness: 0.9, roughness: 0.22 }),
      );
      shaft.position.y = 0.04;
      shaft.rotation.z = -0.18;
      lever.add(shaft);
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.021, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0x252d28, metalness: 0.55, roughness: 0.3 }),
      );
      tip.position.y = 0.083;
      lever.add(tip);
      base.add(lever);
      control.lever = lever;
      plate.userData.control = control;
      socket.userData.control = control;
      shaft.userData.control = control;
      tip.userData.control = control;

      const label = this.makeLabelTexture(control.label);
      const labelMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.16, 0.035),
        new THREE.MeshBasicMaterial({ map: label, transparent: true, side: THREE.DoubleSide }),
      );
      labelMesh.rotation.x = -Math.PI / 2;
      labelMesh.position.set(0, 0.019, 0.045);
      base.add(labelMesh);
      group.add(base);
    });
    return group;
  }

  private makeLabelTexture(label: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('無法建立座艙開關標籤');
    context.fillStyle = '#101914';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#7d9b88';
    context.lineWidth = 3;
    context.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
    context.fillStyle = '#e5f4e9';
    context.font = 'bold 27px ui-monospace, monospace';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, canvas.width / 2, canvas.height / 2, 240);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  private tapKey(code: string): void {
    window.dispatchEvent(new KeyboardEvent('keydown', { code }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code }));
  }

  private onTouchMode = (): void => {
    // System and MFD selectors remain physical 3D switches on phones too.
    this.groups.forEach((group) => { group.visible = true; });
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (document.body.dataset.mode !== 'flying') return;
    if (event.pointerType === 'touch' && this.aircraftView.isPodScreenAt(event.clientX, event.clientY)) {
      this.podTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.podTouches.size === 2) { const [a, b] = [...this.podTouches.values()]; this.podPinchDistance = Math.hypot(a.x - b.x, a.y - b.y); }
      this.host.setPointerCapture(event.pointerId); event.preventDefault(); event.stopImmediatePropagation(); return;
    }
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
    if (control.toggle && control.lever) {
      control.state = !control.state;
      control.lever.rotation.z = control.state ? 0.62 : -0.62;
    }
  };

  dispose(): void {
    this.host.removeEventListener('pointerdown', this.onPointerDown, true);
    this.host.removeEventListener('pointermove', this.onPointerMove);
    this.host.removeEventListener('pointerup', this.onPointerEnd);
    this.host.removeEventListener('pointercancel', this.onPointerEnd);
    window.removeEventListener('cfs:throttle-state', this.onThrottleState);
    window.removeEventListener('cfs:touch-mode', this.onTouchMode);
    this.style.remove();
    this.groups.forEach((group) => {
      group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        materials.forEach((material) => {
          const standard = material as THREE.MeshStandardMaterial;
          if (standard.map) standard.map.dispose();
          material.dispose();
        });
      });
      group.removeFromParent();
    });
  }
}
