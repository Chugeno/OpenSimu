import type { CircuitComponent, Wire, WireType, Point, SimulationResult, Rect, CircuitSnapshot } from '../core/types';
import { Grid } from '../core/Grid';
import { SymbolRenderer } from '../core/SymbolRenderer';
import { SimulationEngine } from '../core/SimulationEngine';
import { COMPONENT_DEFINITIONS, getComponentBounds, updateComponentTerminals } from '../core/ComponentRegistry';

export type ToolType = 
  | 'select' 
  | 'wire_phase' 
  | 'wire_phase_l1'
  | 'wire_phase_l2'
  | 'wire_phase_l3'
  | 'wire_3phase'
  | 'wire_neutral' 
  | 'wire_pe' 
  | 'wire_dc_pos' 
  | 'wire_dc_neg' 
  | 'junction'
  | 'place_component' 
  | 'delete';

export class CanvasView {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  public grid: Grid;
  public showGrid: boolean = true;
  public showCursorGuide: boolean = false;
  private isPointerInside: boolean = false;
  private currentMouseScreen: Point | null = null;

  public components: CircuitComponent[] = [];
  public wires: Wire[] = [];
  public manualNodes: Point[] = [];
  public suppressedNodes: Point[] = [];

  public isSimulation: boolean = false;
  public simulationResult: SimulationResult = { running: false, shortCircuit: false, activeCoils: [] };
  private simIntervalId: number | null = null;

  public activeTool: ToolType = 'select';
  public pendingComponentType: string | null = null;

  // History & Undo / Redo state
  private undoStack: CircuitSnapshot[] = [];
  private redoStack: CircuitSnapshot[] = [];
  private readonly MAX_HISTORY: number = 50;
  private preDragSnapshot: CircuitSnapshot | null = null;
  public onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;

  // Clipboard state
  public clipboard: {
    components: CircuitComponent[];
    wires: Wire[];
    pasteCount: number;
  } | null = null;

  // Multi-selection state
  public selectedComponents: Set<CircuitComponent> = new Set();
  public selectedWires: Set<Wire> = new Set();

  // Pending placement orientation
  public pendingRotation: number = 0;
  public pendingMirrorH: boolean = false;
  public pendingMirrorV: boolean = false;

  public get selectedComponent(): CircuitComponent | null {
    return this.selectedComponents.size === 1 ? Array.from(this.selectedComponents)[0] : null;
  }
  public set selectedComponent(comp: CircuitComponent | null) {
    this.selectedComponents.clear();
    if (comp) this.selectedComponents.add(comp);
  }

  public get selectedWire(): Wire | null {
    return this.selectedWires.size === 1 ? Array.from(this.selectedWires)[0] : null;
  }
  public set selectedWire(wire: Wire | null) {
    this.selectedWires.clear();
    if (wire) this.selectedWires.add(wire);
  }

  // Interaction states
  private isPanning: boolean = false;
  private panStart: Point = { x: 0, y: 0 };
  private spacePressed: boolean = false;

  // Touch & Multi-touch gesture states
  private activePointers: Map<number, Point> = new Map();
  private isPinching: boolean = false;
  private pinchStartDistance: number = 0;
  private pinchStartCenter: Point = { x: 0, y: 0 };
  private pinchStartWorldCenter: Point = { x: 0, y: 0 };
  private pinchStartZoom: number = 1.0;
  public selectedTerminal: {
    point: Point;
    terminal: {
      name: string;
      componentTag: string;
      component: CircuitComponent;
    };
  } | null = null;
  public onTerminalTouch?: (terminal: { name: string; componentTag: string; component: CircuitComponent }, worldPt: Point) => void;

  // Group drag state
  private isDraggingGroup: boolean = false;
  private dragStartWorld: Point = { x: 0, y: 0 };
  private dragStartScreen: Point = { x: 0, y: 0 };
  private touchDragActivated: boolean = true;
  private initialCompPositions: Map<CircuitComponent, Point> = new Map();
  private initialWirePositions: Map<Wire, Point[]> = new Map();

  // Touch double-tap detection (iOS Safari / Chrome WebKit do not fire dblclick on canvas)
  private lastTouchTapTime: number = 0;
  private lastTouchTapScreen: Point | null = null;
  private lastTouchTapCompId: string | null = null;
  private touchTapStartScreen: Point | null = null;
  private touchTapCompId: string | null = null;
  private lastDoubleTapHandledTime: number = 0;

  // CAD Box / Marquee selection state (Window vs Crossing)
  private isBoxSelecting: boolean = false;
  private boxSelectStart: Point = { x: 0, y: 0 };
  private boxSelectCurrent: Point = { x: 0, y: 0 };
  private baseSelectedComponents: Set<CircuitComponent> = new Set();
  private baseSelectedWires: Set<Wire> = new Set();

  // Long-press to box select (Touchscreens)
  private longPressActive: boolean = false;
  private longPressTriggered: boolean = false;
  private longPressProgress: number = 0;
  private longPressPulseProgress: number = 0;
  private longPressStartScreen: Point = { x: 0, y: 0 };
  private longPressStartWorld: Point = { x: 0, y: 0 };
  private longPressRafId: number | null = null;
  private readonly LONG_PRESS_DURATION: number = 300;
  private lastPointerType: string = 'mouse';

  // Wire drawing state (Click-and-drag or Click-to-click CADe_SIMU style)
  private isDrawingWire: boolean = false;
  private wireStartPoint: Point | null = null;
  private isPointerDownForWire: boolean = false;
  private currentMouseWorld: Point = { x: 0, y: 0 };
  private activeMomentaryComp: CircuitComponent | null = null;

  // Snap and hover preview state
  public hoveredSnapTarget: {
    point: Point;
    terminal?: {
      name: string;
      componentTag: string;
      component: CircuitComponent;
    };
    isWire?: boolean;
  } | null = null;
  public hoveredJunctionNode: Point | null = null;

  // Performance caches & Frame Throttle
  private cachedJunctionNodes: Point[] | null = null;
  private renderPending: boolean = false;

  // Callbacks
  public onStatusUpdate?: (status: { x: number; y: number; simStatus: string; zoom: number }) => void;
  public onTagEditRequest?: (comp: CircuitComponent) => void;
  public onShortCircuit?: (result: SimulationResult) => void;
  public onToolChange?: (tool: ToolType, compType: string | null) => void;
  public onSelectionChange?: (hasSelection: boolean, selectedCompsCount: number, selectedWiresCount: number) => void;

  private lastSelectedCompCount: number = -1;
  private lastSelectedWireCount: number = -1;
  private lastSelectedFirstComp: CircuitComponent | null = null;
  private lastSelectedFirstWire: Wire | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.grid = new Grid();

    this.setupEvents();
    SymbolRenderer.onRedrawNeeded = () => this.requestRender();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        this.resize();
      });
      ro.observe(this.canvas);
    }

    this.resize();
    this.render();
  }

  public invalidateJunctionCache() {
    this.cachedJunctionNodes = null;
  }

  public requestRender() {
    if (!this.renderPending) {
      this.renderPending = true;
      requestAnimationFrame(() => {
        this.renderPending = false;
        this.render();
      });
    }
  }

  public resize() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.resetTransform();
    this.ctx.scale(dpr, dpr);
    this.render();
  }

  public setTool(tool: ToolType, compType: string | null = null) {
    this.activeTool = tool;
    this.pendingComponentType = compType;
    this.isDrawingWire = false;
    this.wireStartPoint = null;
    this.isPointerDownForWire = false;
    this.hoveredSnapTarget = null;
    this.hoveredJunctionNode = null;
    this.updateCursor(this.currentMouseWorld);
    if (this.onToolChange) {
      this.onToolChange(tool, compType);
    }
    this.render();
    this.notifyStatus();
  }

  public cancelAction() {
    this.cancelLongPress();
    this.isDrawingWire = false;
    this.wireStartPoint = null;
    this.isPointerDownForWire = false;
    this.isBoxSelecting = false;
    this.isDraggingGroup = false;
    this.hoveredSnapTarget = null;
    this.hoveredJunctionNode = null;
    this.clearSelection();
    this.activeTool = 'select';
    this.pendingComponentType = null;
    this.canvas.style.cursor = 'default';
    if (this.onToolChange) {
      this.onToolChange('select', null);
    }
    this.render();
    this.notifyStatus();
  }

  public findSnapTarget(worldPos: Point, snapRadius: number = 14): {
    point: Point;
    terminal?: {
      name: string;
      componentTag: string;
      component: CircuitComponent;
    };
    isWire?: boolean;
  } | null {
    let bestDist = snapRadius;
    let bestSnap: {
      point: Point;
      terminal?: {
        name: string;
        componentTag: string;
        component: CircuitComponent;
      };
      isWire?: boolean;
    } | null = null;

    // 1. Terminals de componentes (prioridad máxima)
    for (const comp of this.components) {
      for (const term of comp.terminals) {
        const tx = comp.x + term.relX;
        const ty = comp.y + term.relY;
        const d = Math.hypot(worldPos.x - tx, worldPos.y - ty);
        if (d < bestDist) {
          bestDist = d;
          bestSnap = {
            point: { x: tx, y: ty },
            terminal: {
              name: term.name,
              componentTag: comp.tag,
              component: comp,
            },
          };
        }
      }
    }

    if (bestSnap) return bestSnap;

    // 2. Vértices o puntos de cables existentes
    for (const wire of this.wires) {
      for (const pt of wire.points) {
        const d = Math.hypot(worldPos.x - pt.x, worldPos.y - pt.y);
        if (d < bestDist) {
          bestDist = d;
          bestSnap = {
            point: { x: pt.x, y: pt.y },
            isWire: true,
          };
        }
      }
    }

    // 3. Nodos de unión activos
    for (const j of this.getActiveJunctionNodes()) {
      const d = Math.hypot(worldPos.x - j.x, worldPos.y - j.y);
      if (d < bestDist) {
        bestDist = d;
        bestSnap = {
          point: { x: j.x, y: j.y },
          isWire: true,
        };
      }
    }

    return bestSnap;
  }

  public findSnapTargetAtScreen(screenPos: Point, tolerancePx: number = 24): {
    point: Point;
    terminal?: {
      name: string;
      componentTag: string;
      component: CircuitComponent;
    };
    isWire?: boolean;
    isWireEndpoint?: boolean;
  } | null {
    let bestDist = tolerancePx;
    let bestHit: {
      point: Point;
      terminal?: {
        name: string;
        componentTag: string;
        component: CircuitComponent;
      };
      isWire?: boolean;
      isWireEndpoint?: boolean;
    } | null = null;

    // 1. Bornas / Terminales de componentes (prioridad 1)
    for (const comp of this.components) {
      for (const term of comp.terminals) {
        const tx = comp.x + term.relX;
        const ty = comp.y + term.relY;
        const termScreen = this.grid.worldToScreen(tx, ty);
        const d = Math.hypot(screenPos.x - termScreen.x, screenPos.y - termScreen.y);
        if (d < bestDist) {
          bestDist = d;
          bestHit = {
            point: { x: tx, y: ty },
            terminal: {
              name: term.name,
              componentTag: comp.tag,
              component: comp,
            },
          };
        }
      }
    }

    if (bestHit) return bestHit;

    // 2. Extremos y vértices de cables existentes (inicio/fin de cualquier cable para continuar dibujando)
    for (const wire of this.wires) {
      for (const pt of wire.points) {
        const ptScreen = this.grid.worldToScreen(pt.x, pt.y);
        const d = Math.hypot(screenPos.x - ptScreen.x, screenPos.y - ptScreen.y);
        if (d < bestDist) {
          bestDist = d;
          bestHit = {
            point: { x: pt.x, y: pt.y },
            isWire: true,
            isWireEndpoint: true,
          };
        }
      }
    }

    if (bestHit) return bestHit;

    // 3. Nodos de unión activos
    for (const j of this.getActiveJunctionNodes()) {
      const jScreen = this.grid.worldToScreen(j.x, j.y);
      const d = Math.hypot(screenPos.x - jScreen.x, screenPos.y - jScreen.y);
      if (d < bestDist) {
        bestDist = d;
        bestHit = {
          point: { x: j.x, y: j.y },
          isWire: true,
        };
      }
    }

    if (bestHit) return bestHit;

    // 4. Puntos sobre segmentos de cables existentes para derivaciones en T
    const worldPos = this.grid.screenToWorld(screenPos.x, screenPos.y);
    const worldTol = tolerancePx / this.grid.zoom;
    for (const wire of this.wires) {
      for (let i = 0; i < wire.points.length - 1; i++) {
        const p1 = wire.points[i];
        const p2 = wire.points[i + 1];
        const dist = Grid.pointToSegmentDistance(worldPos, p1, p2);
        if (dist < worldTol) {
          const snapped = Grid.snapPoint(worldPos);
          if (Grid.pointToSegmentDistance(snapped, p1, p2) < 4) {
            return {
              point: snapped,
              isWire: true,
            };
          }
        }
      }
    }

    return bestHit;
  }

  public findTerminalAtScreen(screenPos: Point, tolerancePx: number = 24): {
    point: Point;
    terminal: {
      name: string;
      componentTag: string;
      component: CircuitComponent;
    };
  } | null {
    let bestDist = tolerancePx;
    let bestHit: {
      point: Point;
      terminal: {
        name: string;
        componentTag: string;
        component: CircuitComponent;
      };
    } | null = null;

    for (const comp of this.components) {
      for (const term of comp.terminals) {
        const tx = comp.x + term.relX;
        const ty = comp.y + term.relY;
        const termScreen = this.grid.worldToScreen(tx, ty);
        const d = Math.hypot(screenPos.x - termScreen.x, screenPos.y - termScreen.y);
        if (d < bestDist) {
          bestDist = d;
          bestHit = {
            point: { x: tx, y: ty },
            terminal: {
              name: term.name,
              componentTag: comp.tag,
              component: comp,
            },
          };
        }
      }
    }
    return bestHit;
  }

  public updateCursor(worldPos: Point) {
    if (this.spacePressed || this.isPanning) {
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (this.isSimulation) {
      const comp = this.findComponentAt(worldPos);
      const def = comp ? COMPONENT_DEFINITIONS[comp.type] : null;
      if (def && (def.manualAction === 'toggle' || def.manualAction === 'momentary')) {
        this.canvas.style.cursor = 'pointer';
      } else {
        this.canvas.style.cursor = 'default';
      }
      return;
    }

    if (this.activeTool === 'junction') {
      if (this.hoveredJunctionNode) {
        // Hover sobre un nodo existente: cursor indicando acción de borrar/marcar
        this.canvas.style.cursor = 'pointer';
      } else {
        this.canvas.style.cursor = 'crosshair';
      }
      return;
    }

    if (this.activeTool.startsWith('wire_')) {
      this.canvas.style.cursor = 'crosshair';
      return;
    }

    if (this.activeTool === 'place_component') {
      this.canvas.style.cursor = 'crosshair';
      return;
    }

    if (this.activeTool === 'delete') {
      const comp = this.findComponentAt(worldPos);
      const wire = !comp ? this.findWireAt(worldPos) : null;
      this.canvas.style.cursor = comp || wire ? 'pointer' : 'not-allowed';
      return;
    }

    if (this.activeTool === 'select') {
      if (this.isDraggingGroup) {
        this.canvas.style.cursor = 'grabbing';
        return;
      }
      const comp = this.findComponentAt(worldPos);
      const wire = !comp ? this.findWireAt(worldPos) : null;
      if (comp || wire) {
        this.canvas.style.cursor = 'move';
      } else {
        this.canvas.style.cursor = 'default';
      }
      return;
    }

    this.canvas.style.cursor = 'default';
  }

  public static isNormallyClosed(type: string): boolean {
    return (type.endsWith('_nc') && !type.includes('_no_nc') && type !== 'contact_no_nc') || type.startsWith('fuse_');
  }

  public startSimulation() {
    this.isSimulation = true;
    this.activeTool = 'select';
    this.selectedComponent = null;
    this.selectedWire = null;
    this.isDrawingWire = false;
    this.notifyHistoryChange();
    this.stepSimulation();

    if (this.simIntervalId) clearInterval(this.simIntervalId);
    this.simIntervalId = window.setInterval(() => {
      this.simulationTick(100);
    }, 100);
  }

  public stopSimulation() {
    if (this.simIntervalId) {
      clearInterval(this.simIntervalId);
      this.simIntervalId = null;
    }
    this.isSimulation = false;
    this.activeMomentaryComp = null;
    // Reset all component states
    for (const comp of this.components) {
      comp.state.pressed = false;
      comp.state.energized = false;
      comp.state.tripped = false;
      comp.state.prevEnergized = false;
      comp.state.bistableSet = false;
      comp.state.stepRelayActive = false;
      comp.state.fuseBlown = false;
      comp.state.timerActive = false;
      comp.state.timeElapsed = 0;
      comp.state.closed = CanvasView.isNormallyClosed(comp.type);
    }
    this.simulationResult = { running: false, shortCircuit: false, activeCoils: [] };
    this.notifyHistoryChange();
    this.render();
  }

  public stepSimulation() {
    if (!this.isSimulation) return;
    this.simulationResult = SimulationEngine.solve(
      this.components,
      this.wires,
      this.simulationResult.activeCoils,
      this.manualNodes,
      this.suppressedNodes
    );
    this.render();
    this.notifyStatus();

    if (this.simulationResult.shortCircuit && this.onShortCircuit) {
      this.onShortCircuit(this.simulationResult);
    }
  }

  private simulationTick(deltaMs: number) {
    if (!this.isSimulation) return;

    let stateChanged = false;
    let needsRenderOnly = false;

    for (const comp of this.components) {
      if (comp.type === 'connection_timer') {
        const val = comp.state.timeValue ?? 5;
        const unit = comp.state.timeUnit ?? 's';
        const mult = unit === 'h' ? 3600000 : unit === 'min' ? 60000 : 1000;
        const targetMs = val * mult;

        if (comp.state.energized) {
          if (!comp.state.timerActive) {
            comp.state.timeElapsed = (comp.state.timeElapsed ?? 0) + deltaMs;
            needsRenderOnly = true;
            if (comp.state.timeElapsed >= targetMs) {
              comp.state.timerActive = true;
              stateChanged = true;
            }
          }
        } else {
          if ((comp.state.timeElapsed ?? 0) > 0 || comp.state.timerActive) {
            comp.state.timeElapsed = 0;
            comp.state.timerActive = false;
            stateChanged = true;
          }
        }
      } else if (comp.type === 'disconnection_timer') {
        const val = comp.state.timeValue ?? 5;
        const unit = comp.state.timeUnit ?? 's';
        const mult = unit === 'h' ? 3600000 : unit === 'min' ? 60000 : 1000;
        const targetMs = val * mult;

        if (comp.state.energized) {
          if (!comp.state.timerActive || (comp.state.timeElapsed ?? 0) > 0) {
            comp.state.timerActive = true;
            comp.state.timeElapsed = 0;
            stateChanged = true;
          }
        } else {
          if (comp.state.timerActive) {
            comp.state.timeElapsed = (comp.state.timeElapsed ?? 0) + deltaMs;
            needsRenderOnly = true;
            if (comp.state.timeElapsed >= targetMs) {
              comp.state.timerActive = false;
              comp.state.timeElapsed = 0;
              stateChanged = true;
            }
          }
        }
      } else if (comp.type === 'disconnect_connection_timer') {
        const val = comp.state.timeValue ?? 5;
        const unit = comp.state.timeUnit ?? 's';
        const mult = unit === 'h' ? 3600000 : unit === 'min' ? 60000 : 1000;
        const targetMs = val * mult;

        if (comp.state.energized) {
          if (!comp.state.timerActive) {
            comp.state.timeElapsed = (comp.state.timeElapsed ?? 0) + deltaMs;
            needsRenderOnly = true;
            if (comp.state.timeElapsed >= targetMs) {
              comp.state.timerActive = true;
              comp.state.timeElapsed = 0;
              stateChanged = true;
            }
          }
        } else {
          if (comp.state.timerActive) {
            comp.state.timeElapsed = (comp.state.timeElapsed ?? 0) + deltaMs;
            needsRenderOnly = true;
            if (comp.state.timeElapsed >= targetMs) {
              comp.state.timerActive = false;
              comp.state.timeElapsed = 0;
              stateChanged = true;
            }
          }
        }
      } else if (comp.type === 'timer') {
        if (comp.state.timerManualTest === true) {
          if (!comp.state.timerActive) {
            comp.state.timerActive = true;
            stateChanged = true;
          }
        } else {
          const now = new Date();
          const dayMap = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
          const currentDay = dayMap[now.getDay()];
          const currentDays = comp.state.timerDays ?? ['L', 'M', 'X', 'J', 'V'];
          const dayMatches = currentDays.includes(currentDay);
          const onTime = comp.state.timerOnTime ?? '08:00';
          const offTime = comp.state.timerOffTime ?? '18:00';
          const currentMinutes = now.getHours() * 60 + now.getMinutes();
          const [onH, onM] = onTime.split(':').map(Number);
          const [offH, offM] = offTime.split(':').map(Number);
          const onMinutes = onH * 60 + onM;
          const offMinutes = offH * 60 + offM;
          const timeMatches =
            onMinutes <= offMinutes
              ? currentMinutes >= onMinutes && currentMinutes < offMinutes
              : currentMinutes >= onMinutes || currentMinutes < offMinutes;
          const shouldBeActive = dayMatches && timeMatches;
          if (comp.state.timerActive !== shouldBeActive) {
            comp.state.timerActive = shouldBeActive;
            stateChanged = true;
          }
        }
      }
    }

    if (stateChanged) {
      this.stepSimulation();
    } else if (needsRenderOnly) {
      this.render();
    }
  }

  public clearCircuit() {
    if (this.components.length > 0 || this.wires.length > 0 || this.manualNodes.length > 0) {
      this.saveSnapshot();
    }
    this.components = [];
    this.wires = [];
    this.manualNodes = [];
    this.suppressedNodes = [];
    this.clearSelection();
    this.invalidateJunctionCache();
    this.stopSimulation();
  }

  // --- UNDO / REDO (HISTORIAL) ---
  public canUndo(): boolean {
    return !this.isSimulation && this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return !this.isSimulation && this.redoStack.length > 0;
  }

  public notifyHistoryChange() {
    if (this.onHistoryChange) {
      this.onHistoryChange(this.canUndo(), this.canRedo());
    }
  }

  public createSnapshot(): CircuitSnapshot {
    return JSON.parse(
      JSON.stringify({
        components: this.components,
        wires: this.wires,
        manualNodes: this.manualNodes,
        suppressedNodes: this.suppressedNodes,
      })
    );
  }

  public saveSnapshot() {
    if (this.isSimulation) return;
    this.undoStack.push(this.createSnapshot());
    if (this.undoStack.length > this.MAX_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.notifyHistoryChange();
  }

  public pushPreSnapshot(snapshot: CircuitSnapshot) {
    if (this.isSimulation) return;
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.MAX_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.notifyHistoryChange();
  }

  public undo(): boolean {
    if (!this.canUndo()) return false;
    const current = this.createSnapshot();
    this.redoStack.push(current);
    const prev = this.undoStack.pop()!;
    this.restoreSnapshot(prev);
    this.notifyHistoryChange();
    return true;
  }

  public redo(): boolean {
    if (!this.canRedo()) return false;
    const current = this.createSnapshot();
    this.undoStack.push(current);
    const next = this.redoStack.pop()!;
    this.restoreSnapshot(next);
    this.notifyHistoryChange();
    return true;
  }

  private restoreSnapshot(snapshot: CircuitSnapshot) {
    this.components = snapshot.components || [];
    this.wires = snapshot.wires || [];
    this.manualNodes = snapshot.manualNodes || [];
    this.suppressedNodes = snapshot.suppressedNodes || [];
    this.clearSelection();
    this.invalidateJunctionCache();
    this.render();
  }

  public clearHistory() {
    this.undoStack = [];
    this.redoStack = [];
    this.notifyHistoryChange();
  }

  // --- ROTACIÓN Y ESPEJADO (TODOS LOS ELEMENTOS) ---
  public rotateSelected(deltaDegrees: number): void {
    if (this.isSimulation) return;

    if (this.selectedComponents.size > 0) {
      this.saveSnapshot();
      for (const comp of this.selectedComponents) {
        comp.rotation = ((comp.rotation || 0) + deltaDegrees) % 360;
        if (comp.rotation < 0) comp.rotation += 360;
        updateComponentTerminals(comp);
      }
      this.invalidateJunctionCache();
      this.render();
    } else if (this.activeTool === 'place_component') {
      this.pendingRotation = ((this.pendingRotation + deltaDegrees) % 360 + 360) % 360;
      this.render();
    }
  }

  public mirrorSelectedHorizontal(): void {
    if (this.isSimulation) return;

    if (this.selectedComponents.size > 0) {
      this.saveSnapshot();
      for (const comp of this.selectedComponents) {
        comp.mirrorH = !comp.mirrorH;
        updateComponentTerminals(comp);
      }
      this.invalidateJunctionCache();
      this.render();
    } else if (this.activeTool === 'place_component') {
      this.pendingMirrorH = !this.pendingMirrorH;
      this.render();
    }
  }

  public mirrorSelectedVertical(): void {
    if (this.isSimulation) return;

    if (this.selectedComponents.size > 0) {
      this.saveSnapshot();
      for (const comp of this.selectedComponents) {
        comp.mirrorV = !comp.mirrorV;
        updateComponentTerminals(comp);
      }
      this.invalidateJunctionCache();
      this.render();
    } else if (this.activeTool === 'place_component') {
      this.pendingMirrorV = !this.pendingMirrorV;
      this.render();
    }
  }

  public deleteSelected(): void {
    if (this.isSimulation) return;
    if (this.selectedComponents.size > 0 || this.selectedWires.size > 0) {
      this.saveSnapshot();
      this.components = this.components.filter((c) => !this.selectedComponents.has(c));
      this.wires = this.wires.filter((w) => !this.selectedWires.has(w));
      this.clearSelection();
      this.invalidateJunctionCache();
      this.render();
    }
  }

  // --- PORTAPAPELES (COPIAR / CORTAR / PEGAR / DUPLICAR / SELECCIONAR TODO) ---
  public selectAll() {
    if (this.isSimulation) return;
    this.selectedComponents = new Set(this.components);
    this.selectedWires = new Set(this.wires);
    this.render();
  }

  public copy(): boolean {
    if (this.isSimulation) return false;
    if (this.selectedComponents.size === 0 && this.selectedWires.size === 0) {
      return false;
    }

    const selectedComps = Array.from(this.selectedComponents);
    const selectedWiresList = Array.from(this.selectedWires);

    // Inclusión inteligente de cables que conectan los componentes seleccionados
    const selectedCompTerminals: Point[] = [];
    for (const c of selectedComps) {
      for (const t of c.terminals) {
        selectedCompTerminals.push({ x: c.x + t.relX, y: c.y + t.relY });
      }
    }

    const allWiresToCopy = new Set<Wire>(selectedWiresList);
    for (const w of this.wires) {
      if (allWiresToCopy.has(w) || w.points.length < 2) continue;
      const pStart = w.points[0];
      const pEnd = w.points[w.points.length - 1];
      const startConnected = selectedCompTerminals.some((pt) => Grid.pointsEqual(pt, pStart, 4));
      const endConnected = selectedCompTerminals.some((pt) => Grid.pointsEqual(pt, pEnd, 4));
      if (startConnected && endConnected) {
        allWiresToCopy.add(w);
      }
    }

    this.clipboard = {
      components: JSON.parse(JSON.stringify(selectedComps)),
      wires: JSON.parse(JSON.stringify(Array.from(allWiresToCopy))),
      pasteCount: 0,
    };

    return true;
  }

  public cut(): boolean {
    if (this.isSimulation) return false;
    if (this.selectedComponents.size === 0 && this.selectedWires.size === 0) {
      return false;
    }
    this.copy();
    this.saveSnapshot();
    this.components = this.components.filter((c) => !this.selectedComponents.has(c));
    this.wires = this.wires.filter((w) => !this.selectedWires.has(w));
    this.clearSelection();
    this.invalidateJunctionCache();
    this.render();
    return true;
  }

  public paste(): boolean {
    if (this.isSimulation || !this.clipboard) return false;
    if (this.clipboard.components.length === 0 && this.clipboard.wires.length === 0) {
      return false;
    }

    this.saveSnapshot();

    this.clipboard.pasteCount++;
    const offset = this.clipboard.pasteCount * 20;

    // Vincular tags comunes: si se copió bobina -KM1 y contacto aux -KM1, ambos pasan a -KM2
    const tagMap = new Map<string, string>();
    const usedTags = new Set(this.components.map((c) => c.tag));

    for (const origComp of this.clipboard.components) {
      const origTag = origComp.tag;
      if (!tagMap.has(origTag)) {
        if (!origTag || origTag === 'Texto' || origTag === 'SVG') {
          tagMap.set(origTag, origTag);
        } else {
          const newTag = this.getNextAvailableTag(origTag, usedTags);
          tagMap.set(origTag, newTag);
          usedTags.add(newTag);
        }
      }
    }

    const newComps: CircuitComponent[] = [];
    for (const comp of this.clipboard.components) {
      const cloned: CircuitComponent = JSON.parse(JSON.stringify(comp));
      cloned.id = `c_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      cloned.x += offset;
      cloned.y += offset;
      cloned.tag = tagMap.get(comp.tag) || comp.tag;
      cloned.state = {
        ...comp.state,
        pressed: false,
        closed: CanvasView.isNormallyClosed(comp.type),
        energized: false,
        tripped: false,
        timeElapsed: 0,
        timerActive: false,
        bistableSet: false,
        stepRelayActive: false,
        prevEnergized: false,
        motorConnection: undefined,
        motorSpeed: undefined,
        poles: comp.state?.poles || 1,
      };
      for (const t of cloned.terminals) {
        t.potential = 'NONE';
      }
      newComps.push(cloned);
    }

    const newWires: Wire[] = [];
    for (const wire of this.clipboard.wires) {
      const cloned: Wire = JSON.parse(JSON.stringify(wire));
      cloned.id = `w_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
      cloned.points = cloned.points.map((p) => ({ x: p.x + offset, y: p.y + offset }));
      cloned.potential = 'NONE';
      newWires.push(cloned);
    }

    this.components.push(...newComps);
    this.wires.push(...newWires);

    // Seleccionar automáticamente los nuevos elementos pegados
    this.selectedComponents = new Set(newComps);
    this.selectedWires = new Set(newWires);

    this.invalidateJunctionCache();
    this.render();
    return true;
  }

  public duplicate(): boolean {
    if (this.isSimulation) return false;
    if (this.selectedComponents.size === 0 && this.selectedWires.size === 0) {
      return false;
    }
    if (this.copy()) {
      return this.paste();
    }
    return false;
  }

  private getNextAvailableTag(originalTag: string, reservedTags?: Set<string>): string {
    const match = originalTag.match(/^(.*?)(\d+)$/);
    let prefix = originalTag;
    let nextNum = 1;
    if (match) {
      prefix = match[1];
      nextNum = parseInt(match[2], 10) + 1;
    } else {
      nextNum = 2;
    }

    const existingTags = reservedTags || new Set(this.components.map((c) => c.tag));
    let candidate = `${prefix}${nextNum}`;
    while (existingTags.has(candidate)) {
      nextNum++;
      candidate = `${prefix}${nextNum}`;
    }
    return candidate;
  }

  public resetZoom() {
    this.grid.zoom = 1.0;
    this.grid.panX = 60;
    this.grid.panY = 60;
    this.render();
    this.notifyStatus();
  }

  public zoomIn() {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.width > 0 ? rect.width / 2 : (this.canvas.clientWidth / 2 || window.innerWidth / 2);
    const cy = rect.height > 0 ? rect.height / 2 : (this.canvas.clientHeight / 2 || 300);
    const worldCenter = this.grid.screenToWorld(cx, cy);
    const newZoom = Math.min(4.0, this.grid.zoom * 1.25);
    this.grid.zoom = newZoom;
    this.grid.panX = cx - worldCenter.x * newZoom;
    this.grid.panY = cy - worldCenter.y * newZoom;
    this.render();
    this.notifyStatus();
  }

  public zoomOut() {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.width > 0 ? rect.width / 2 : (this.canvas.clientWidth / 2 || window.innerWidth / 2);
    const cy = rect.height > 0 ? rect.height / 2 : (this.canvas.clientHeight / 2 || 300);
    const worldCenter = this.grid.screenToWorld(cx, cy);
    const newZoom = Math.max(0.2, this.grid.zoom / 1.25);
    this.grid.zoom = newZoom;
    this.grid.panX = cx - worldCenter.x * newZoom;
    this.grid.panY = cy - worldCenter.y * newZoom;
    this.render();
    this.notifyStatus();
  }

  public getVisibleCenterSnapped(): Point {
    const rect = this.canvas.getBoundingClientRect();
    const visibleLeft = Math.max(0, rect.left);
    const visibleRight = Math.min(window.innerWidth, rect.right > 0 ? rect.right : window.innerWidth);
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(window.innerHeight, rect.bottom > 0 ? rect.bottom : window.innerHeight);

    const screenCenterX = visibleRight > visibleLeft
      ? (visibleLeft + visibleRight) / 2
      : window.innerWidth / 2;
    const screenCenterY = visibleBottom > visibleTop
      ? (visibleTop + visibleBottom) / 2
      : rect.top + (rect.height > 0 ? rect.height / 2 : 250);

    const canvasLocalX = screenCenterX - rect.left;
    const canvasLocalY = screenCenterY - rect.top;
    return Grid.snapPoint(this.grid.screenToWorld(canvasLocalX, canvasLocalY));
  }

  public placeComponentAtVisibleCenter(type: string): CircuitComponent | null {
    const def = COMPONENT_DEFINITIONS[type];
    if (!def) return null;

    const rect = this.canvas.getBoundingClientRect();
    const visibleLeft = Math.max(0, rect.left);
    const visibleRight = Math.min(window.innerWidth, rect.right > 0 ? rect.right : window.innerWidth);
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(window.innerHeight, rect.bottom > 0 ? rect.bottom : window.innerHeight);

    const screenCenterX = visibleRight > visibleLeft
      ? (visibleLeft + visibleRight) / 2
      : window.innerWidth / 2;
    const screenCenterY = visibleBottom > visibleTop
      ? (visibleTop + visibleBottom) / 2
      : rect.top + (rect.height > 0 ? rect.height / 2 : 250);

    const canvasLocalX = screenCenterX - rect.left;
    const canvasLocalY = screenCenterY - rect.top;
    const worldCenter = this.grid.screenToWorld(canvasLocalX, canvasLocalY);

    const compW = def.width || 40;
    const compH = def.height || 60;
    const posX = Grid.snap(worldCenter.x - compW / 2);
    const posY = Grid.snap(worldCenter.y - compH / 2);

    this.placeComponent(type, { x: posX, y: posY });
    this.render();
    this.notifyStatus();
    return this.selectedComponent;
  }

  public notifyStatus() {
    if (!this.onStatusUpdate) return;
    let simMsg = 'Modo Edición';
    if (this.isSimulation) {
      simMsg = this.simulationResult.shortCircuit
        ? `⚠️ ${this.simulationResult.shortCircuitMessage}`
        : '▶️ Simulación en Curso (OK)';
    }
    this.onStatusUpdate({
      x: Math.round(this.currentMouseWorld.x),
      y: Math.round(this.currentMouseWorld.y),
      simStatus: simMsg,
      zoom: Math.round(this.grid.zoom * 100),
    });
  }

  private setupEvents() {
    window.addEventListener('resize', () => this.resize());

    window.addEventListener('keydown', (e) => {
      // Ignore global canvas shortcuts if typing inside an input, textarea or editable element
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const isCmdOrCtrl = e.metaKey || e.ctrlKey;

      if (isCmdOrCtrl) {
        if (!e.shiftKey && e.code === 'KeyZ') {
          e.preventDefault();
          this.undo();
          return;
        }
        if ((e.shiftKey && e.code === 'KeyZ') || e.code === 'KeyY') {
          e.preventDefault();
          this.redo();
          return;
        }
        if (e.code === 'KeyC') {
          e.preventDefault();
          this.copy();
          return;
        }
        if (e.code === 'KeyX') {
          e.preventDefault();
          this.cut();
          return;
        }
        if (e.code === 'KeyV') {
          e.preventDefault();
          this.paste();
          return;
        }
        if (e.code === 'KeyD') {
          e.preventDefault();
          this.duplicate();
          return;
        }
        if (e.code === 'KeyA') {
          e.preventDefault();
          this.selectAll();
          return;
        }
      } else {
        // Atajos sin Ctrl/Cmd
        if (e.code === 'KeyR') {
          e.preventDefault();
          this.rotateSelected(e.shiftKey ? -90 : 90);
          return;
        }
        if (e.code === 'KeyH') {
          e.preventDefault();
          if (e.shiftKey) {
            this.mirrorSelectedVertical();
          } else {
            this.mirrorSelectedHorizontal();
          }
          return;
        }
        if (e.code === 'KeyY') {
          e.preventDefault();
          this.mirrorSelectedVertical();
          return;
        }
      }

      if (e.code === 'Space') {
        this.spacePressed = true;
      } else if (e.code === 'Delete' || e.code === 'Backspace') {
        if (!this.isSimulation) {
          if (this.selectedComponents.size > 0 || this.selectedWires.size > 0) {
            this.saveSnapshot();
            this.components = this.components.filter((c) => !this.selectedComponents.has(c));
            this.wires = this.wires.filter((w) => !this.selectedWires.has(w));
            this.clearSelection();
            this.invalidateJunctionCache();
            this.render();
          }
        }
      } else if (e.code === 'Escape') {
        this.cancelAction();
      } else if (e.code === 'Enter' || e.code === 'F2') {
        if (!this.isSimulation && this.selectedComponents.size === 1 && this.onTagEditRequest) {
          const comp = Array.from(this.selectedComponents)[0];
          this.onTagEditRequest(comp);
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePressed = false;
      }
    });

    // Suppress context menu on canvas and trigger cancelAction only on desktop right-click
    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (
        this.lastPointerType === 'touch' ||
        this.longPressActive ||
        this.longPressTriggered ||
        this.isBoxSelecting ||
        this.activePointers.size > 0
      ) {
        return;
      }
      this.cancelAction();
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      const isZoom = e.altKey || e.ctrlKey || e.metaKey;

      if (isZoom) {
        // Zoom centrado en el cursor (Alt + ruedita, o dos dedos pinch trackpad con e.ctrlKey)
        const worldBefore = this.grid.screenToWorld(mouseX, mouseY);
        
        // Factor suave según si es trackpad pinch (delta pequeño) o ruedita mecánica
        const zoomDelta = -e.deltaY * (e.ctrlKey ? 0.01 : 0.0025);
        const clampedDelta = Math.max(-0.4, Math.min(0.4, zoomDelta));
        const factor = Math.exp(clampedDelta);
        const newZoom = Math.max(0.2, Math.min(4.0, this.grid.zoom * factor));

        this.grid.zoom = newZoom;
        this.grid.panX = mouseX - worldBefore.x * newZoom;
        this.grid.panY = mouseY - worldBefore.y * newZoom;
      } else {
        // Desplazamiento / Pan (Trackpad 360°, o ruedita de mouse vertical, Shift para horizontal)
        let dx = e.deltaX;
        let dy = e.deltaY;

        if (e.shiftKey) {
          // Si mantiene Shift, asegurar desplazamiento horizontal
          if (Math.abs(dx) < Math.abs(dy)) {
            dx = dy;
            dy = 0;
          }
        }

        this.grid.panX -= dx;
        this.grid.panY -= dy;
      }

      this.render();
      this.notifyStatus();
    }, { passive: false });

    this.canvas.addEventListener('pointerenter', (e) => this.handlePointerEnter(e));
    this.canvas.addEventListener('pointerleave', (e) => this.handlePointerLeave(e));
    this.canvas.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.handlePointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.handlePointerCancel(e));
    this.canvas.addEventListener('dblclick', (e) => this.handleDoubleClick(e));
  }

  private handlePointerEnter(e: PointerEvent) {
    this.isPointerInside = true;
    const rect = this.canvas.getBoundingClientRect();
    this.currentMouseScreen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    this.currentMouseWorld = this.grid.screenToWorld(this.currentMouseScreen.x, this.currentMouseScreen.y);
    if (this.showCursorGuide) {
      this.requestRender();
    }
  }

  private handlePointerLeave(_e: PointerEvent) {
    this.isPointerInside = false;
    this.currentMouseScreen = null;
    if (this.showCursorGuide) {
      this.requestRender();
    }
  }

  private handlePointerDown(e: PointerEvent) {
    this.lastPointerType = e.pointerType;
    if (e.pointerType === 'touch') {
      e.preventDefault();
    }
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {}

    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    this.activePointers.set(e.pointerId, { x: sx, y: sy });
    this.isPointerInside = true;
    this.currentMouseScreen = { x: sx, y: sy };
    this.currentMouseWorld = this.grid.screenToWorld(sx, sy);

    // Multi-touch: 2 o más dedos -> Pinch to Zoom & Pan simultáneo
    if (this.activePointers.size >= 2) {
      this.resetTouchTapState();
      if (this.isDraggingGroup) {
        // Revertir arrastre de componentes para evitar desplazamientos accidentales con 2 dedos
        for (const [comp, initPos] of this.initialCompPositions.entries()) {
          comp.x = initPos.x;
          comp.y = initPos.y;
        }
        for (const [wire, initPts] of this.initialWirePositions.entries()) {
          wire.points = initPts.map((p) => ({ ...p }));
        }
        this.isDraggingGroup = false;
        this.initialCompPositions.clear();
        this.initialWirePositions.clear();
        this.preDragSnapshot = null;
      }
      this.cancelLongPress();
      this.isBoxSelecting = false;
      this.isPanning = false;
      this.isDrawingWire = false;
      this.wireStartPoint = null;

      const pts = Array.from(this.activePointers.values());
      this.isPinching = true;
      this.pinchStartDistance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      this.pinchStartCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      this.pinchStartWorldCenter = this.grid.screenToWorld(this.pinchStartCenter.x, this.pinchStartCenter.y);
      this.pinchStartZoom = this.grid.zoom;
      this.requestRender();
      return;
    }

    // Right click (CADe_SIMU style: cancels placement/tool, liberates mouse)
    if (e.button === 2) {
      e.preventDefault();
      this.cancelAction();
      return;
    }

    const world = this.grid.screenToWorld(sx, sy);
    const snapped = Grid.snapPoint(world);

    // Pan with middle click or space + left click
    if (e.button === 1 || this.spacePressed) {
      this.resetTouchTapCandidate();
      this.isPanning = true;
      this.panStart = { x: sx - this.grid.panX, y: sy - this.grid.panY };
      return;
    }

    if (this.isSimulation) {
      this.resetTouchTapCandidate();
      // In simulation mode, clicking interacts according to manualAction (toggle / momentary)
      const clickedComp = this.findComponentAt(world);
      if (clickedComp) {
        const def = COMPONENT_DEFINITIONS[clickedComp.type];
        let action = def?.manualAction || 'none';
        if (clickedComp.type.startsWith('pushbutton_emergency_')) {
          action = clickedComp.state?.latching ? 'toggle' : 'momentary';
        }
        const targetTag = clickedComp.tag;

        // Elementos vinculados por nombre idéntico (case-sensitive exact match estilo CADe_SIMU)
        const isNamedDevice = Boolean(targetTag && targetTag !== 'Texto' && targetTag !== 'SVG');
        const linkedComps = isNamedDevice
          ? this.components.filter((c) => c.tag === targetTag)
          : [clickedComp];

        if (action === 'momentary') {
          this.activeMomentaryComp = clickedComp;
          const wasAlreadyPressed = Boolean(clickedComp.state.pressed);
          const nextPressed = !wasAlreadyPressed;

          for (const c of linkedComps) {
            c.state.pressed = nextPressed;
          }
          this.stepSimulation();
        } else if (action === 'toggle') {
          if (clickedComp.type === 'switch_I_0_II') {
            const nextStep = ((clickedComp.state.switchStep ?? 0) + 1) % 4;
            const nextPos = nextStep === 1 ? 1 : nextStep === 3 ? 2 : 0;
            for (const c of linkedComps) {
              c.state.switchStep = nextStep;
              c.state.position = nextPos;
              c.state.closed = nextPos !== 0;
            }
          } else if (clickedComp.type === 'thermal_relay_3p') {
            const willBeTripped = !clickedComp.state.tripped;
            for (const c of linkedComps) {
              c.state.tripped = willBeTripped;
            }
          } else if (clickedComp.state.tripped) {
            for (const c of linkedComps) {
              c.state.tripped = false;
              c.state.closed = false;
            }
          } else {
            const willBeClosed = !clickedComp.state.closed;
            for (const c of linkedComps) {
              c.state.tripped = false;
              c.state.pressed = false;
              const isNC = CanvasView.isNormallyClosed(c.type);
              const clickedIsNC = CanvasView.isNormallyClosed(clickedComp.type);
              if (isNC === clickedIsNC) {
                c.state.closed = willBeClosed;
              } else {
                c.state.closed = !willBeClosed;
              }
            }
          }
          this.stepSimulation();
        }
      }
      return;
    }

    // Edit Mode Actions
    if (this.activeTool !== 'select') {
      this.resetTouchTapCandidate();
    }

    if (this.activeTool === 'place_component' && this.pendingComponentType) {
      this.placeComponent(this.pendingComponentType, snapped);
      if (e.pointerType === 'touch') {
        this.activeTool = 'select';
        this.pendingComponentType = null;
        if (this.onToolChange) {
          this.onToolChange('select', null);
        }
      }
      this.render();
      return;
    }

    if (this.activeTool === 'junction') {
      const isTouch = e.pointerType === 'touch';
      this.toggleJunctionNode(world, isTouch ? { x: sx, y: sy } : undefined);
      const activeNodes = this.getActiveJunctionNodes();
      const tol = isTouch ? 26 : 14;
      this.hoveredJunctionNode =
        activeNodes.find((n) => {
          const s = this.grid.worldToScreen(n.x, n.y);
          return Math.hypot(s.x - sx, s.y - sy) <= tol || Grid.pointsEqual(n, snapped, 8);
        }) || null;
      this.updateCursor(world);
      return;
    }

    if (this.activeTool.startsWith('wire_')) {
      const isTouch = e.pointerType === 'touch';
      const snapTarget = this.findSnapTargetAtScreen({ x: sx, y: sy }, isTouch ? 28 : 16);
      const snapPt = snapTarget ? snapTarget.point : snapped;
      this.hoveredSnapTarget = snapTarget || null;

      if (this.wireStartPoint && !this.isPointerDownForWire) {
        // Second click of click-click mode: commit wire segment
        const end = this.getOrthogonalEnd(this.wireStartPoint, snapPt);
        if (Grid.distance(this.wireStartPoint, end) >= Grid.STEP) {
          this.commitWire(this.wireStartPoint, end, this.activeTool);
          this.wireStartPoint = null;
          this.isDrawingWire = false;
          this.render();
          return;
        }
      }

      // Start new wire (either drag or click)
      this.wireStartPoint = snapPt;
      this.isPointerDownForWire = true;
      this.isDrawingWire = true;
      this.render();
      return;
    }

    if (this.activeTool === 'delete') {
      const comp = this.findComponentAt(world);
      if (comp) {
        this.saveSnapshot();
        this.components = this.components.filter((c) => c !== comp);
        this.selectedComponents.delete(comp);
        this.invalidateJunctionCache();
        this.render();
        return;
      }
      const wire = this.findWireAt(world);
      if (wire) {
        this.saveSnapshot();
        this.wires = this.wires.filter((w) => w !== wire);
        this.selectedWires.delete(wire);
        this.invalidateJunctionCache();
        this.render();
        return;
      }
    }

    if (this.activeTool === 'select') {
      const isTouch = e.pointerType === 'touch';
      const isMultiModifier = e.shiftKey || e.ctrlKey || e.metaKey;

      // En modo selección: NO interceptamos el borne de forma exclusiva para bloquear el arrastre.
      // Si toca sobre el componente o cerca de cualquiera de sus bornas, seleccionamos el componente y permitimos arrastrarlo inmediatamente.
      const touchMargin = isTouch ? 15 / this.grid.zoom : 0;
      let comp = this.findComponentAt(world, touchMargin);
      if (!comp) {
        const termHit = this.findTerminalAtScreen({ x: sx, y: sy }, isTouch ? 28 : 14);
        if (termHit) {
          comp = termHit.terminal.component;
        }
      }
      const wire = !comp ? this.findWireAt(world) : null;

      if (comp) {
        this.selectedTerminal = null;
        if (isTouch) {
          this.touchTapStartScreen = { x: sx, y: sy };
          this.touchTapCompId = comp.id;
        } else {
          this.resetTouchTapCandidate();
        }
        if (isMultiModifier) {
          if (this.selectedComponents.has(comp)) {
            this.selectedComponents.delete(comp);
          } else {
            this.selectedComponents.add(comp);
          }
        } else {
          // If clicking an unselected component without shift, make it the sole selection
          if (!this.selectedComponents.has(comp)) {
            this.clearSelection();
            this.selectedComponents.add(comp);
          }
        }

        // Start dragging group if comp is in selectedComponents
        if (this.selectedComponents.has(comp)) {
          this.isDraggingGroup = true;
          this.dragStartWorld = { ...snapped };
          this.dragStartScreen = { x: sx, y: sy };
          this.touchDragActivated = !isTouch;
          this.recordInitialPositions();
          this.preDragSnapshot = this.createSnapshot();
        }
        this.render();
        return;
      }

      if (wire) {
        this.resetTouchTapState();
        this.selectedTerminal = null;
        if (isMultiModifier) {
          if (this.selectedWires.has(wire)) {
            this.selectedWires.delete(wire);
          } else {
            this.selectedWires.add(wire);
          }
        } else {
          if (!this.selectedWires.has(wire)) {
            this.clearSelection();
            this.selectedWires.add(wire);
          }
        }

        if (this.selectedWires.has(wire)) {
          this.isDraggingGroup = true;
          this.dragStartWorld = { ...snapped };
          this.dragStartScreen = { x: sx, y: sy };
          this.touchDragActivated = !isTouch;
          this.recordInitialPositions();
          this.preDragSnapshot = this.createSnapshot();
        }
        this.render();
        return;
      }

      // Toque en fondo vacío
      this.selectedTerminal = null;
      if (isTouch) {
        this.resetTouchTapState();
        // En pantalla táctil: iniciar pulsación larga para Selección por Caja (Marquee CAD)
        this.startLongPress(sx, sy, world, isMultiModifier);
        this.panStart = { x: sx - this.grid.panX, y: sy - this.grid.panY };
        this.render();
        return;
      }

      // En escritorio con mouse: selección por caja (Marquee CAD)
      this.isBoxSelecting = true;
      this.boxSelectStart = { ...world };
      this.boxSelectCurrent = { ...world };

      if (isMultiModifier) {
        this.baseSelectedComponents = new Set(this.selectedComponents);
        this.baseSelectedWires = new Set(this.selectedWires);
      } else {
        this.clearSelection();
        this.baseSelectedComponents = new Set();
        this.baseSelectedWires = new Set();
      }
      this.render();
    }
  }

  private handlePointerMove(e: PointerEvent) {
    if (e.pointerType === 'touch') {
      e.preventDefault();
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, { x: sx, y: sy });
    }

    // 1. Pinch to Zoom & Pan multitáctil (2 dedos)
    if (this.isPinching && this.activePointers.size >= 2) {
      this.cancelLongPress();
      const pts = Array.from(this.activePointers.values());
      const currentDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const currentCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };

      if (this.pinchStartDistance > 0) {
        const scale = currentDist / this.pinchStartDistance;
        const newZoom = Math.max(0.2, Math.min(4.0, this.pinchStartZoom * scale));
        this.grid.zoom = newZoom;
        this.grid.panX = currentCenter.x - this.pinchStartWorldCenter.x * newZoom;
        this.grid.panY = currentCenter.y - this.pinchStartWorldCenter.y * newZoom;
        this.requestRender();
        this.notifyStatus();
      }
      return;
    }

    const world = this.grid.screenToWorld(sx, sy);
    const snapped = Grid.snapPoint(world);
    this.currentMouseWorld = world;
    this.isPointerInside = true;
    this.currentMouseScreen = { x: sx, y: sy };

    // 2. CAD Box Selection (prioridad inmediata para arrastre con dedo tras pulsación larga o con mouse)
    if (this.isBoxSelecting && !this.isSimulation) {
      this.boxSelectCurrent = { ...world };
      this.updateBoxSelection(e.shiftKey || e.ctrlKey || e.metaKey);
      this.requestRender();
      return;
    }

    // 3. Si hay pulsación larga activa antes de dispararse y el usuario mueve el dedo:
    // umbral de tolerancia táctil (14px) para no cancelar por micro-temblor involuntario
    if (this.longPressActive && !this.longPressTriggered) {
      const moveDist = Math.hypot(sx - this.longPressStartScreen.x, sy - this.longPressStartScreen.y);
      if (moveDist > 14) {
        this.cancelLongPress();
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
          this.clearSelection();
        }
        this.isPanning = true;
      }
    }

    if (this.isPanning) {
      this.grid.panX = sx - this.panStart.x;
      this.grid.panY = sy - this.panStart.y;
      this.requestRender();
      this.notifyStatus();
      return;
    }

    // Detectar snap para cables (bornas, vértices de cables o nodos)
    if (this.activeTool.startsWith('wire_') && !this.isSimulation) {
      const isTouch = e.pointerType === 'touch';
      this.hoveredSnapTarget = this.findSnapTargetAtScreen({ x: sx, y: sy }, isTouch ? 28 : 16);
    } else {
      this.hoveredSnapTarget = null;
    }

    // Detectar nodo existente para herramienta junction
    if (this.activeTool === 'junction' && !this.isSimulation) {
      const activeNodes = this.getActiveJunctionNodes();
      const isTouch = e.pointerType === 'touch';
      const tol = isTouch ? 26 : 14;
      this.hoveredJunctionNode =
        activeNodes.find((n) => {
          const s = this.grid.worldToScreen(n.x, n.y);
          return Math.hypot(s.x - sx, s.y - sy) <= tol || Grid.pointsEqual(n, snapped, 8);
        }) || null;
    } else {
      this.hoveredJunctionNode = null;
    }

    this.updateCursor(world);
    this.notifyStatus();

    if (this.isDraggingGroup && !this.isSimulation) {
      if (!this.touchDragActivated) {
        const screenMove = Math.hypot(sx - this.dragStartScreen.x, sy - this.dragStartScreen.y);
        if (screenMove < 8) {
          return;
        }
        this.touchDragActivated = true;
        this.touchTapStartScreen = null;
        this.touchTapCompId = null;
      }
      const dx = snapped.x - this.dragStartWorld.x;
      const dy = snapped.y - this.dragStartWorld.y;

      for (const [comp, initPos] of this.initialCompPositions.entries()) {
        comp.x = initPos.x + dx;
        comp.y = initPos.y + dy;
      }
      for (const [wire, initPts] of this.initialWirePositions.entries()) {
        wire.points = initPts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      }
      this.requestRender();
      return;
    }

    // Redibujar en tiempo real si hay herramienta interactiva activa o guía de cursor
    if (
      this.isDrawingWire ||
      this.activeTool.startsWith('wire_') ||
      this.activeTool === 'junction' ||
      this.activeTool === 'place_component' ||
      this.activeTool === 'delete' ||
      this.showCursorGuide
    ) {
      this.requestRender();
    }
  }

  private handlePointerUp(e: PointerEvent) {
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {}
    this.activePointers.delete(e.pointerId);

    if (this.isPinching) {
      if (this.activePointers.size < 2) {
        this.isPinching = false;
        // Si aún queda 1 dedo en pantalla, reanclar suavemente el paneo para evitar saltos
        if (this.activePointers.size === 1) {
          const remainingPt = Array.from(this.activePointers.values())[0];
          this.isPanning = true;
          this.panStart = { x: remainingPt.x - this.grid.panX, y: remainingPt.y - this.grid.panY };
        }
      }
      this.requestRender();
      return;
    }

    if (this.longPressActive) {
      if (!this.longPressTriggered) {
        this.cancelLongPress();
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
          this.clearSelection();
        }
      } else {
        this.cancelLongPress();
      }
    }

    if (this.isPanning && this.activePointers.size === 0) {
      this.isPanning = false;
    }

    if (e.pointerType === 'touch' && this.activePointers.size === 0) {
      if (this.selectedComponents.size === 0) {
        this.isPointerInside = false;
        this.currentMouseScreen = null;
      }
    }

    if (this.isDraggingGroup) {
      this.isDraggingGroup = false;
      let moved = false;
      for (const [comp, initPos] of this.initialCompPositions.entries()) {
        if (comp.x !== initPos.x || comp.y !== initPos.y) {
          moved = true;
          break;
        }
      }
      if (!moved) {
        for (const [wire, initPts] of this.initialWirePositions.entries()) {
          if (wire.points.some((p, idx) => p.x !== initPts[idx]?.x || p.y !== initPts[idx]?.y)) {
            moved = true;
            break;
          }
        }
      }

      if (moved) {
        this.invalidateJunctionCache();
        if (this.preDragSnapshot) {
          this.pushPreSnapshot(this.preDragSnapshot);
        }
      } else if (
        e.pointerType === 'touch' &&
        !this.isSimulation &&
        this.activeTool === 'select' &&
        this.activePointers.size === 0 &&
        this.touchTapStartScreen !== null &&
        this.touchTapCompId !== null
      ) {
        const rect = this.canvas.getBoundingClientRect();
        const upSx = e.clientX - rect.left;
        const upSy = e.clientY - rect.top;
        const tapDrift = Math.hypot(upSx - this.touchTapStartScreen.x, upSy - this.touchTapStartScreen.y);
        if (tapDrift <= 20) {
          const now = performance.now();
          const isDoubleTap =
            this.lastTouchTapCompId === this.touchTapCompId &&
            this.lastTouchTapScreen !== null &&
            now - this.lastTouchTapTime <= 420 &&
            Math.hypot(upSx - this.lastTouchTapScreen.x, upSy - this.lastTouchTapScreen.y) <= 44;

          if (isDoubleTap) {
            const tappedComp = this.components.find((c) => c.id === this.touchTapCompId);
            this.resetTouchTapState();
            this.lastDoubleTapHandledTime = now;
            if (tappedComp && this.onTagEditRequest) {
              this.onTagEditRequest(tappedComp);
            }
          } else {
            this.lastTouchTapTime = now;
            this.lastTouchTapScreen = { x: upSx, y: upSy };
            this.lastTouchTapCompId = this.touchTapCompId;
          }
        } else {
          this.resetTouchTapState();
        }
      }
      this.resetTouchTapCandidate();
      this.preDragSnapshot = null;
      this.initialCompPositions.clear();
      this.initialWirePositions.clear();
      this.requestRender();
    }

    if (this.isBoxSelecting) {
      const rw = Math.abs(this.boxSelectCurrent.x - this.boxSelectStart.x);
      const rh = Math.abs(this.boxSelectCurrent.y - this.boxSelectStart.y);
      this.isBoxSelecting = false;
      this.cancelLongPress();
      if (rw < 4 && rh < 4 && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        this.clearSelection();
      }
      this.render();
      return;
    }

    if (this.isDrawingWire && this.wireStartPoint && this.isPointerDownForWire) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = this.grid.screenToWorld(sx, sy);
      const isTouch = e.pointerType === 'touch';
      const snapTarget = this.hoveredSnapTarget || this.findSnapTargetAtScreen({ x: sx, y: sy }, isTouch ? 28 : 16);
      const snapPt = snapTarget ? snapTarget.point : world;
      const end = this.getOrthogonalEnd(this.wireStartPoint, snapPt);

      if (Grid.distance(this.wireStartPoint, end) >= Grid.STEP) {
        this.commitWire(this.wireStartPoint, end, this.activeTool);
        this.wireStartPoint = null;
        this.isDrawingWire = false;
        this.isPointerDownForWire = false;
        this.render();
      } else {
        // Did not drag: remain in wire placement mode for click-to-click placement
        this.isPointerDownForWire = false;
      }
    }

    if (this.isSimulation) {
      if (this.activeMomentaryComp) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const world = this.grid.screenToWorld(sx, sy);
        const compAtRelease = this.findComponentAt(world);

        const targetTag = this.activeMomentaryComp.tag;
        const isNamedDevice = Boolean(targetTag && targetTag !== 'Texto' && targetTag !== 'SVG');
        const linkedComps = isNamedDevice
          ? this.components.filter((c) => c.tag === targetTag)
          : [this.activeMomentaryComp];

        // Se considera soltado dentro si el mouse está sobre el pulsador activo o sobre cualquiera del mismo grupo vinculado
        const releasedInside = compAtRelease && (compAtRelease === this.activeMomentaryComp || (isNamedDevice && compAtRelease.tag === targetTag));

        if (releasedInside) {
          // Soltó DENTRO del pulsador: vuelve a reposo para todo el grupo
          for (const c of linkedComps) {
            c.state.pressed = false;
          }
          this.stepSimulation();
        } else {
          // Soltó FUERA del pulsador: ¡COMPORTAMIENTO CADe_SIMU!
          // Al arrastrar el cursor y soltar fuera, todo el grupo queda presionado/enclavado
          for (const c of linkedComps) {
            c.state.pressed = true;
          }
          this.stepSimulation();
        }
        this.activeMomentaryComp = null;
      }
    }
  }

  private handlePointerCancel(e: PointerEvent) {
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {}
    this.activePointers.delete(e.pointerId);
    this.cancelLongPress();
    if (this.activePointers.size < 2) {
      this.isPinching = false;
    }
    if (this.activePointers.size === 0) {
      this.isPanning = false;
      this.isDraggingGroup = false;
      this.isBoxSelecting = false;
      this.resetTouchTapCandidate();
      if (e.pointerType === 'touch' && this.selectedComponents.size === 0) {
        this.isPointerInside = false;
        this.currentMouseScreen = null;
      }
    }
    this.requestRender();
  }

  private resetTouchTapCandidate() {
    this.touchTapStartScreen = null;
    this.touchTapCompId = null;
    this.touchDragActivated = true;
  }

  private resetTouchTapState() {
    this.resetTouchTapCandidate();
    this.lastTouchTapTime = 0;
    this.lastTouchTapScreen = null;
    this.lastTouchTapCompId = null;
  }

  private getOrthogonalEnd(start: Point, current: Point): Point {
    const target = this.hoveredSnapTarget ? this.hoveredSnapTarget.point : Grid.snapPoint(current);
    const dx = Math.abs(target.x - start.x);
    const dy = Math.abs(target.y - start.y);
    if (dx >= dy) {
      return { x: target.x, y: start.y };
    } else {
      return { x: start.x, y: target.y };
    }
  }

  private commitWire(start: Point, end: Point, tool: ToolType) {
    if (Grid.distance(start, end) < Grid.STEP) return;

    this.saveSnapshot();

    if (tool === 'wire_3phase') {
      const isHorizontal = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
      const offsets = [0, 40, 80];
      const wireTypes: WireType[] = ['phase_l1', 'phase_l2', 'phase_l3'];

      for (let p = 0; p < 3; p++) {
        const p1 = isHorizontal
          ? { x: start.x, y: start.y + offsets[p] }
          : { x: start.x + offsets[p], y: start.y };
        const p2 = isHorizontal
          ? { x: end.x, y: end.y + offsets[p] }
          : { x: end.x + offsets[p], y: end.y };

        this.wires.push({
          id: `w_${Date.now()}_${p}_${Math.random().toString(36).substr(2, 4)}`,
          type: wireTypes[p],
          points: [p1, p2],
          potential: 'NONE',
        });
      }
    } else {
      const wireType = tool.replace('wire_', '') as WireType;
      this.wires.push({
        id: `w_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        type: wireType,
        points: [{ ...start }, { ...end }],
        potential: 'NONE',
      });
    }

    this.invalidateJunctionCache();
  }

  private startLongPress(sx: number, sy: number, world: Point, isMultiModifier: boolean = false) {
    this.cancelLongPress();
    this.longPressActive = true;
    this.longPressTriggered = false;
    this.longPressProgress = 0;
    this.longPressPulseProgress = 0;
    this.longPressStartScreen = { x: sx, y: sy };
    this.longPressStartWorld = { x: world.x, y: world.y };

    if (isMultiModifier) {
      this.baseSelectedComponents = new Set(this.selectedComponents);
      this.baseSelectedWires = new Set(this.selectedWires);
    } else {
      this.baseSelectedComponents = new Set();
      this.baseSelectedWires = new Set();
    }

    const startTime = performance.now();
    const updateProgress = () => {
      if (!this.longPressActive || this.longPressTriggered) return;
      const elapsed = performance.now() - startTime;
      this.longPressProgress = Math.min(1.0, elapsed / this.LONG_PRESS_DURATION);
      this.requestRender();

      if (this.longPressProgress >= 1.0) {
        this.triggerLongPressBoxSelect();
      } else {
        this.longPressRafId = requestAnimationFrame(updateProgress);
      }
    };
    this.longPressRafId = requestAnimationFrame(updateProgress);
  }

  private triggerLongPressBoxSelect() {
    this.longPressTriggered = true;
    this.longPressProgress = 0;
    this.isPanning = false;
    this.isBoxSelecting = true;
    this.boxSelectStart = { ...this.longPressStartWorld };
    this.boxSelectCurrent = { ...this.longPressStartWorld };

    // Vibración háptica suave si el dispositivo lo soporta
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(35);
      } catch {}
    }

    const pulseStart = performance.now();
    const pulseDuration = 220;
    const updatePulse = () => {
      const elapsed = performance.now() - pulseStart;
      this.longPressPulseProgress = Math.min(1.0, elapsed / pulseDuration);
      this.requestRender();
      if (this.longPressPulseProgress < 1.0 && this.longPressActive) {
        requestAnimationFrame(updatePulse);
      }
    };
    requestAnimationFrame(updatePulse);
  }

  private cancelLongPress() {
    if (this.longPressRafId !== null) {
      cancelAnimationFrame(this.longPressRafId);
      this.longPressRafId = null;
    }
    this.longPressActive = false;
    this.longPressTriggered = false;
    this.longPressProgress = 0;
    this.longPressPulseProgress = 0;
  }

  private renderLongPressFeedback(ctx: CanvasRenderingContext2D) {
    const { x, y } = this.longPressStartScreen;
    ctx.save();

    // Pulso expansivo al activarse el modo selección
    if (this.longPressPulseProgress > 0) {
      const alpha = Math.max(0, 1.0 - this.longPressPulseProgress);
      const pulseRadius = 32 + this.longPressPulseProgress * 22;
      ctx.strokeStyle = `rgba(56, 189, 248, ${alpha * 0.9})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, pulseRadius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(34, 197, 94, ${alpha * 0.7})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, pulseRadius - 8, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = `rgba(56, 189, 248, ${alpha})`;
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (this.longPressProgress > 0) {
      const radius = 32;
      const progress = this.longPressProgress;

      // 1. Fondo oscuro circular translúcido para alto contraste sobre lienzo blanco
      ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.beginPath();
      ctx.arc(x, y, radius + 8, 0, Math.PI * 2);
      ctx.fill();

      // 2. Anillo de guía tenue
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();

      // 3. Arco de progreso que se va llenando en sentido horario desde las 12h
      const startAngle = -Math.PI / 2;
      const endAngle = startAngle + progress * Math.PI * 2;
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(x, y, radius, startAngle, endAngle);
      ctx.stroke();

      // 4. Perla brillante indicadora en la punta del arco
      const dotX = x + radius * Math.cos(endAngle);
      const dotY = y + radius * Math.sin(endAngle);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(dotX, dotY, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // 5. Punto central de enfoque
      ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private handleDoubleClick(e: MouseEvent) {
    if (this.isSimulation) return;
    if (performance.now() - this.lastDoubleTapHandledTime < 500) return;
    const rect = this.canvas.getBoundingClientRect();
    const world = this.grid.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const comp = this.findComponentAt(world);
    if (comp && this.onTagEditRequest) {
      this.onTagEditRequest(comp);
    }
  }

  public placeComponent(type: string, pos: Point) {
    const def = COMPONENT_DEFINITIONS[type];
    if (!def) return;

    this.saveSnapshot();

    // Auto-numbering across shared prefix so different sub-types don't share the same tag by default
    let tag = def.defaultTag;
    if (tag.startsWith('-') || tag === 'L') {
      tag = this.getNextAvailableTag(`${tag}0`);
    }

    const newComp: CircuitComponent = {
      id: `c_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      type: def.type,
      tag,
      x: pos.x,
      y: pos.y,
      rotation: this.pendingRotation || 0,
      mirrorH: this.pendingMirrorH,
      mirrorV: this.pendingMirrorV,
      terminals: def.terminals.map((t) => ({ ...t, potential: 'NONE' })),
      state: {
        pressed: false,
        closed: CanvasView.isNormallyClosed(def.type),
        energized: false,
        poles: def.poles || 1,
        protectionType: def.type.startsWith('motor_breaker_') ? 'mag' : undefined,
        color: def.type === 'pilot_light' ? 'green' : undefined,
        position: def.type === 'switch_I_0_II' ? 0 : undefined,
        switchStep: def.type === 'switch_I_0_II' ? 0 : undefined,
      },
    };
    updateComponentTerminals(newComp);

    this.components.push(newComp);
    this.clearSelection();
    this.selectedComponents.add(newComp);
  }

  public clearSelection() {
    this.selectedComponents.clear();
    this.selectedWires.clear();
    this.selectedTerminal = null;
    this.notifySelectionChange();
  }

  public notifySelectionChange() {
    const compCount = this.selectedComponents.size;
    const wireCount = this.selectedWires.size;
    const firstComp = compCount > 0 ? Array.from(this.selectedComponents)[0] : null;
    const firstWire = wireCount > 0 ? Array.from(this.selectedWires)[0] : null;

    if (
      compCount !== this.lastSelectedCompCount ||
      wireCount !== this.lastSelectedWireCount ||
      firstComp !== this.lastSelectedFirstComp ||
      firstWire !== this.lastSelectedFirstWire
    ) {
      this.lastSelectedCompCount = compCount;
      this.lastSelectedWireCount = wireCount;
      this.lastSelectedFirstComp = firstComp;
      this.lastSelectedFirstWire = firstWire;
      if (this.onSelectionChange) {
        this.onSelectionChange(compCount > 0 || wireCount > 0, compCount, wireCount);
      }
    }
  }

  private recordInitialPositions() {
    this.initialCompPositions.clear();
    for (const comp of this.selectedComponents) {
      this.initialCompPositions.set(comp, { x: comp.x, y: comp.y });
    }
    this.initialWirePositions.clear();
    for (const wire of this.selectedWires) {
      this.initialWirePositions.set(wire, wire.points.map((p) => ({ ...p })));
    }
  }

  private updateBoxSelection(isMultiModifier: boolean) {
    const rx = Math.min(this.boxSelectStart.x, this.boxSelectCurrent.x);
    const ry = Math.min(this.boxSelectStart.y, this.boxSelectCurrent.y);
    const rw = Math.abs(this.boxSelectCurrent.x - this.boxSelectStart.x);
    const rh = Math.abs(this.boxSelectCurrent.y - this.boxSelectStart.y);

    const isCrossing = this.boxSelectCurrent.x < this.boxSelectStart.x;
    const boxRect: Rect = { x: rx, y: ry, width: rw, height: rh };

    if (rw < 3 && rh < 3) {
      if (!isMultiModifier) {
        this.clearSelection();
      }
      return;
    }

    const matchedComps = new Set<CircuitComponent>();
    const matchedWires = new Set<Wire>();

    for (const comp of this.components) {
      const bounds = getComponentBounds(comp);
      if (isCrossing) {
        if (Grid.rectIntersectsRect(bounds, boxRect)) {
          matchedComps.add(comp);
        }
      } else {
        if (Grid.rectContainsRect(boxRect, bounds)) {
          matchedComps.add(comp);
        }
      }
    }

    for (const wire of this.wires) {
      if (wire.points.length === 0) continue;
      if (isCrossing) {
        let touched = false;
        for (let i = 0; i < wire.points.length - 1; i++) {
          if (Grid.segmentIntersectsRect(wire.points[i], wire.points[i + 1], boxRect)) {
            touched = true;
            break;
          }
        }
        if (touched) {
          matchedWires.add(wire);
        }
      } else {
        const allInside = wire.points.every((pt) => Grid.rectContainsPoint(boxRect, pt));
        if (allInside) {
          matchedWires.add(wire);
        }
      }
    }

    if (isMultiModifier) {
      this.selectedComponents = new Set([...this.baseSelectedComponents, ...matchedComps]);
      this.selectedWires = new Set([...this.baseSelectedWires, ...matchedWires]);
    } else {
      this.selectedComponents = matchedComps;
      this.selectedWires = matchedWires;
    }
  }

  private findComponentAt(p: Point, margin: number = 0): CircuitComponent | null {
    for (let i = this.components.length - 1; i >= 0; i--) {
      const c = this.components[i];
      const bounds = getComponentBounds(c);
      if (
        p.x >= bounds.x - margin &&
        p.x <= bounds.x + bounds.width + margin &&
        p.y >= bounds.y - margin &&
        p.y <= bounds.y + bounds.height + margin
      ) {
        return c;
      }
    }
    return null;
  }

  private findWireAt(p: Point): Wire | null {
    for (const w of this.wires) {
      for (let i = 0; i < w.points.length - 1; i++) {
        if (Grid.pointToSegmentDistance(p, w.points[i], w.points[i + 1]) < 6) {
          return w;
        }
      }
    }
    return null;
  }

  public render() {
    const { ctx } = this;
    const rect = this.canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);

    // 1. Draw Grid
    if (this.showGrid) {
      this.renderGrid(rect.width, rect.height);
    }

    // 2. Setup World Matrix
    ctx.save();
    ctx.translate(this.grid.panX, this.grid.panY);
    ctx.scale(this.grid.zoom, this.grid.zoom);

    // 3. Draw Wires
    this.renderWires();

    // 4. Draw Components
    for (const comp of this.components) {
      SymbolRenderer.renderComponent(
        ctx,
        comp,
        this.isSimulation,
        this.selectedComponents.has(comp) && !this.isSimulation,
        this.grid.zoom
      );
    }

    // 5. Draw Active Wire Preview (During Drawing)
    if (this.isDrawingWire && this.wireStartPoint) {
      const snapPt = this.hoveredSnapTarget ? this.hoveredSnapTarget.point : this.currentMouseWorld;
      const end = this.getOrthogonalEnd(this.wireStartPoint, snapPt);
      ctx.save();

      if (this.activeTool === 'wire_3phase') {
        const isHorizontal = Math.abs(end.x - this.wireStartPoint.x) >= Math.abs(end.y - this.wireStartPoint.y);
        const offsets = [0, 40, 80];
        const colors = ['#854d0e', '#0f172a', '#dc2626'];

        for (let p = 0; p < 3; p++) {
          const p1 = isHorizontal
            ? { x: this.wireStartPoint.x, y: this.wireStartPoint.y + offsets[p] }
            : { x: this.wireStartPoint.x + offsets[p], y: this.wireStartPoint.y };
          const p2 = isHorizontal
            ? { x: end.x, y: end.y + offsets[p] }
            : { x: end.x + offsets[p], y: end.y };

          ctx.strokeStyle = colors[p];
          ctx.lineWidth = 2.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();

          ctx.fillStyle = colors[p];
          ctx.beginPath();
          ctx.arc(p1.x, p1.y, 3.5, 0, Math.PI * 2);
          ctx.arc(p2.x, p2.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        let wireColor = '#854d0e';
        if (this.activeTool === 'wire_phase' || this.activeTool === 'wire_phase_l1') wireColor = '#854d0e';
        else if (this.activeTool === 'wire_phase_l2') wireColor = '#0f172a';
        else if (this.activeTool === 'wire_phase_l3') wireColor = '#dc2626';
        else if (this.activeTool === 'wire_neutral') wireColor = '#0284c7';
        else if (this.activeTool === 'wire_pe') wireColor = '#16a34a';
        else if (this.activeTool === 'wire_dc_pos') wireColor = '#dc2626';
        else if (this.activeTool === 'wire_dc_neg') wireColor = '#1e3a8a';

        if (this.activeTool === 'wire_pe') {
          // Vista previa punteada Verde y Amarillo
          ctx.strokeStyle = '#16a34a';
          ctx.lineWidth = 2.5;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(this.wireStartPoint.x, this.wireStartPoint.y);
          ctx.lineTo(end.x, end.y);
          ctx.stroke();

          ctx.strokeStyle = '#eab308';
          ctx.lineDashOffset = 6;
          ctx.stroke();
        } else {
          ctx.strokeStyle = wireColor;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(this.wireStartPoint.x, this.wireStartPoint.y);
          ctx.lineTo(end.x, end.y);
          ctx.stroke();
        }

        // Start and end indicator points
        ctx.fillStyle = wireColor;
        ctx.beginPath();
        ctx.arc(this.wireStartPoint.x, this.wireStartPoint.y, 3.5, 0, Math.PI * 2);
        ctx.arc(end.x, end.y, 3.5, 0, Math.PI * 2);
        ctx.fill();

        // Highlight terminal snap target if endpoint lands on a terminal
        if (this.hoveredSnapTarget?.terminal) {
          const t = this.hoveredSnapTarget.terminal;
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 2;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(end.x, end.y, 8, 0, Math.PI * 2);
          ctx.stroke();

          ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
          const text = `${t.componentTag} : ${t.name}`;
          ctx.font = 'bold 11px sans-serif';
          const tw = ctx.measureText(text).width;
          ctx.fillRect(end.x + 10, end.y - 20, tw + 10, 18);
          ctx.strokeStyle = '#10b981';
          ctx.strokeRect(end.x + 10, end.y - 20, tw + 10, 18);
          ctx.fillStyle = '#34d399';
          ctx.fillText(text, end.x + 15, end.y - 7);
        }
      }
      ctx.restore();
    }

    // 5b. Draw Active Wire Anchor Preview (Before First Click)
    if (!this.isDrawingWire && this.activeTool.startsWith('wire_') && !this.isSimulation) {
      ctx.save();
      const anchor = this.hoveredSnapTarget ? this.hoveredSnapTarget.point : Grid.snapPoint(this.currentMouseWorld);

      if (this.hoveredSnapTarget?.terminal) {
        const t = this.hoveredSnapTarget.terminal;
        // Aro brillante verde para borna
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 8, 0, Math.PI * 2);
        ctx.stroke();

        // Cruz de puntería interna
        ctx.beginPath();
        ctx.moveTo(anchor.x - 4, anchor.y);
        ctx.lineTo(anchor.x + 4, anchor.y);
        ctx.moveTo(anchor.x, anchor.y - 4);
        ctx.lineTo(anchor.x, anchor.y + 4);
        ctx.stroke();

        // Tooltip flotante con tag y nombre de borna
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        const text = `${t.componentTag} : ${t.name}`;
        ctx.font = 'bold 11px sans-serif';
        const tw = ctx.measureText(text).width;
        ctx.fillRect(anchor.x + 10, anchor.y - 20, tw + 10, 18);
        ctx.strokeStyle = '#10b981';
        ctx.strokeRect(anchor.x + 10, anchor.y - 20, tw + 10, 18);
        ctx.fillStyle = '#34d399';
        ctx.fillText(text, anchor.x + 15, anchor.y - 7);
      } else if (this.hoveredSnapTarget?.isWire) {
        // Aro cyan para conexión a cable existente
        ctx.strokeStyle = '#06b6d4';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 6.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#06b6d4';
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        const text = 'Conexión a Cable';
        ctx.font = 'bold 11px sans-serif';
        const tw = ctx.measureText(text).width;
        ctx.fillRect(anchor.x + 10, anchor.y - 20, tw + 10, 18);
        ctx.strokeStyle = '#06b6d4';
        ctx.strokeRect(anchor.x + 10, anchor.y - 20, tw + 10, 18);
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(text, anchor.x + 15, anchor.y - 7);
      } else {
        // Marcador sutil sobre rejilla libre
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 5.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 6. Draw Component Placement Ghost
    if (this.activeTool === 'place_component' && this.pendingComponentType && !this.isSimulation) {
      const snapped = Grid.snapPoint(this.currentMouseWorld);
      ctx.save();
      ctx.globalAlpha = 0.5;
      const ghostDef = COMPONENT_DEFINITIONS[this.pendingComponentType];
      if (ghostDef) {
        const ghostComp: CircuitComponent = {
          id: 'ghost',
          type: ghostDef.type,
          tag: ghostDef.defaultTag,
          x: snapped.x,
          y: snapped.y,
          rotation: this.pendingRotation || 0,
          mirrorH: this.pendingMirrorH,
          mirrorV: this.pendingMirrorV,
          terminals: ghostDef.terminals.map((t) => ({ ...t, potential: 'NONE' })),
          state: { closed: CanvasView.isNormallyClosed(ghostDef.type), poles: ghostDef.poles || 1 },
        };
        updateComponentTerminals(ghostComp);
        SymbolRenderer.renderComponent(ctx, ghostComp, false, false);
      }
      ctx.restore();
    }

    // 6b. Draw Junction Node Tool Hover Indicator
    if (this.activeTool === 'junction' && !this.isSimulation) {
      const snapped = Grid.snapPoint(this.currentMouseWorld);
      ctx.save();

      if (this.hoveredJunctionNode) {
        const j = this.hoveredJunctionNode;
        // Halo rojo translúcido y círculo con signo menos indicando borrar
        ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
        ctx.beginPath();
        ctx.arc(j.x, j.y, 12, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(j.x, j.y, 7, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(j.x - 3.5, j.y);
        ctx.lineTo(j.x + 3.5, j.y);
        ctx.stroke();

        // Tooltip flotante: "Borrar nodo"
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.font = 'bold 11px sans-serif';
        const text = '🗑️ Borrar nodo';
        const tw = ctx.measureText(text).width;
        ctx.fillRect(j.x + 10, j.y - 20, tw + 10, 18);
        ctx.strokeStyle = '#ef4444';
        ctx.strokeRect(j.x + 10, j.y - 20, tw + 10, 18);
        ctx.fillStyle = '#f87171';
        ctx.fillText(text, j.x + 15, j.y - 7);
      } else {
        // Halo cyan y círculo con punto central indicando crear
        ctx.fillStyle = 'rgba(6, 182, 212, 0.2)';
        ctx.beginPath();
        ctx.arc(snapped.x, snapped.y, 11, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#0284c7';
        ctx.beginPath();
        ctx.arc(snapped.x, snapped.y, 3.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(snapped.x, snapped.y, 7, 0, Math.PI * 2);
        ctx.stroke();

        // Tooltip flotante: "Crear nodo"
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.font = 'bold 11px sans-serif';
        const text = '➕ Crear nodo';
        const tw = ctx.measureText(text).width;
        ctx.fillRect(snapped.x + 10, snapped.y - 20, tw + 10, 18);
        ctx.strokeStyle = '#38bdf8';
        ctx.strokeRect(snapped.x + 10, snapped.y - 20, tw + 10, 18);
        ctx.fillStyle = '#38bdf8';
        ctx.fillText(text, snapped.x + 15, snapped.y - 7);
      }
      ctx.restore();
    }

    // 7. Draw Short Circuit Location Spark
    if (this.isSimulation && this.simulationResult.shortCircuit && this.simulationResult.shortCircuitLocation) {
      const loc = this.simulationResult.shortCircuitLocation;
      ctx.save();

      // Outer alert aura
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, 22, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.35)';
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 8-pointed starburst / explosion spark
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#b91c1c';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      const spikes = 8;
      const outerR = 16;
      const innerR = 7;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const angle = (i * Math.PI) / spikes - Math.PI / 2;
        const sx = loc.x + Math.cos(angle) * r;
        const sy = loc.y + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Central core
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(loc.x, loc.y, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Label above
      ctx.font = 'bold 11px sans-serif';
      ctx.fillStyle = '#b91c1c';
      ctx.textAlign = 'center';
      ctx.fillText('💥 CORTOCIRCUITO', loc.x, loc.y - 20);

      ctx.restore();
    }

    // 8. Draw CAD Box / Marquee Selection
    if (this.isBoxSelecting && !this.isSimulation) {
      const rx = Math.min(this.boxSelectStart.x, this.boxSelectCurrent.x);
      const ry = Math.min(this.boxSelectStart.y, this.boxSelectCurrent.y);
      const rw = Math.abs(this.boxSelectCurrent.x - this.boxSelectStart.x);
      const rh = Math.abs(this.boxSelectCurrent.y - this.boxSelectStart.y);
      const isCrossing = this.boxSelectCurrent.x < this.boxSelectStart.x;

      ctx.save();
      if (isCrossing) {
        // Crossing Selection (Right to Left): Green translucent, dashed border
        ctx.fillStyle = 'rgba(34, 197, 94, 0.18)';
        ctx.strokeStyle = '#16a34a';
        ctx.lineWidth = 1.2 / this.grid.zoom;
        ctx.setLineDash([5 / this.grid.zoom, 4 / this.grid.zoom]);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      } else {
        // Window Selection (Left to Right): Blue translucent, solid border
        ctx.fillStyle = 'rgba(59, 130, 246, 0.18)';
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.2 / this.grid.zoom;
        ctx.setLineDash([]);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
      ctx.restore();
    }

    // 9. Highlight selected terminal (tapped on touchscreen or clicked)
    if (this.selectedTerminal && !this.isSimulation) {
      const tp = this.selectedTerminal.point;
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
      ctx.lineWidth = 2.5 / this.grid.zoom;
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Floating label badge
      const t = this.selectedTerminal.terminal;
      const text = `${t.componentTag} : ${t.name}`;
      ctx.font = 'bold 11px sans-serif';
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.fillRect(tp.x + 12, tp.y - 20, tw + 10, 18);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1;
      ctx.strokeRect(tp.x + 12, tp.y - 20, tw + 10, 18);
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText(text, tp.x + 17, tp.y - 7);
      ctx.restore();
    }

    ctx.restore();

    // 10. Long-Press Box Selection Visual Feedback (Screen Space)
    if (this.longPressActive && (this.longPressProgress > 0 || (this.longPressPulseProgress > 0 && this.longPressPulseProgress < 1.0))) {
      this.renderLongPressFeedback(ctx);
    }

    // 11. Cursor Crosshair Guide (Screen Space)
    if (this.showCursorGuide && !this.isPinching) {
      const anchorToSelected =
        this.selectedComponents.size > 0 &&
        !this.isSimulation &&
        (this.isDraggingGroup || (this.lastPointerType === 'touch' && !this.isPointerInside));
      if (anchorToSelected || (this.isPointerInside && this.currentMouseScreen)) {
        this.renderCursorGuide(ctx, rect.width, rect.height);
      }
    }

    this.notifySelectionChange();
  }

  private renderCursorGuide(ctx: CanvasRenderingContext2D, width: number, height: number) {
    // Función auxiliar para obtener el borne o punto superior izquierdo de un componente
    const getTopLeftPoint = (comp: CircuitComponent): Point => {
      if (comp.terminals && comp.terminals.length > 0) {
        let bestTerm = comp.terminals[0];
        for (let i = 1; i < comp.terminals.length; i++) {
          const t = comp.terminals[i];
          if (t.relY < bestTerm.relY - 0.1 || (Math.abs(t.relY - bestTerm.relY) <= 0.1 && t.relX < bestTerm.relX)) {
            bestTerm = t;
          }
        }
        return { x: comp.x + bestTerm.relX, y: comp.y + bestTerm.relY };
      }
      return { x: comp.x, y: comp.y };
    };

    let guideWorld: Point;
    let isSnappedToTerminal = false;

    // Prioridad 1: Si se está arrastrando un componente o en móvil sin puntero activo
    const anchorToSelected =
      this.selectedComponents.size > 0 &&
      !this.isSimulation &&
      (this.isDraggingGroup || (this.lastPointerType === 'touch' && !this.isPointerInside));
    if (anchorToSelected) {
      let bestPoint: Point | null = null;
      let hasTerminal = false;

      for (const comp of this.selectedComponents) {
        const pt = getTopLeftPoint(comp);
        const compHasTerms = Boolean(comp.terminals && comp.terminals.length > 0);
        if (!bestPoint) {
          bestPoint = pt;
          hasTerminal = compHasTerms;
        } else {
          // Superior (menor Y) y a igual Y, izquierdo (menor X)
          if (pt.y < bestPoint.y - 0.1 || (Math.abs(pt.y - bestPoint.y) <= 0.1 && pt.x < bestPoint.x)) {
            bestPoint = pt;
            hasTerminal = compHasTerms;
          }
        }
      }

      if (bestPoint) {
        guideWorld = bestPoint;
        isSnappedToTerminal = hasTerminal;
      } else {
        if (!this.currentMouseScreen) return;
        guideWorld = Grid.snapPoint(this.currentMouseWorld);
      }
    } else if (this.hoveredSnapTarget?.point) {
      guideWorld = { ...this.hoveredSnapTarget.point };
      isSnappedToTerminal = Boolean(this.hoveredSnapTarget.terminal);
    } else {
      if (!this.currentMouseScreen) return;
      guideWorld = Grid.snapPoint(this.currentMouseWorld);

      // Buscar el borne superior izquierdo del componente más cercano dentro del radio de atracción
      const snapRadiusWorld = 20 / this.grid.zoom; // ~20px en pantalla
      let closestDist = snapRadiusWorld;
      let primaryTermPoint: Point | null = null;

      for (const comp of this.components) {
        if (!comp.terminals || comp.terminals.length === 0) continue;

        const termPt = getTopLeftPoint(comp);
        const dist = Math.hypot(this.currentMouseWorld.x - termPt.x, this.currentMouseWorld.y - termPt.y);

        if (dist < closestDist) {
          closestDist = dist;
          primaryTermPoint = termPt;
        }
      }

      if (primaryTermPoint) {
        guideWorld = primaryTermPoint;
        isSnappedToTerminal = true;
      }
    }

    // Convertir la coordenada imantada a espacio de pantalla para dibujar líneas nítidas de 1px
    const guideScreen = this.grid.worldToScreen(guideWorld.x, guideWorld.y);
    const gx = Math.round(guideScreen.x) + 0.5;
    const gy = Math.round(guideScreen.y) + 0.5;

    ctx.save();
    ctx.strokeStyle = isSnappedToTerminal ? '#10b981' : '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);

    // Horizontal full-width guide line
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(width, gy);
    ctx.stroke();

    // Vertical full-height guide line
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, height);
    ctx.stroke();

    // Mira central en la intersección imantada
    ctx.setLineDash([]);
    ctx.strokeStyle = isSnappedToTerminal ? '#059669' : '#0284c7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(gx - 6, gy);
    ctx.lineTo(gx + 6, gy);
    ctx.moveTo(gx, gy - 6);
    ctx.lineTo(gx, gy + 6);
    ctx.stroke();

    if (isSnappedToTerminal) {
      ctx.fillStyle = 'rgba(16, 185, 129, 0.35)';
      ctx.beginPath();
      ctx.arc(gx, gy, 6.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private renderGrid(w: number, h: number) {
    const { ctx } = this;
    const baseStep = Grid.STEP * this.grid.zoom;

    // Si el paso de puntos en pantalla es muy denso (< 14px), agrupamos de a múltiplos
    // para mantener siempre entre 500 y 2.000 puntos visibles como máximo.
    let multiplier = 1;
    if (baseStep < 7) {
      multiplier = 4;
    } else if (baseStep < 14) {
      multiplier = 2;
    }

    const effectiveStep = baseStep * multiplier;
    const startX = this.grid.panX % effectiveStep;
    const startY = this.grid.panY % effectiveStep;

    // Dibujamos todos los puntos en un único trazado por lotes (1 sola llamada a fill() en GPU)
    ctx.save();
    ctx.fillStyle = multiplier > 1 ? '#94a3b8' : '#cbd5e1';
    ctx.beginPath();

    const dotRadius = multiplier > 1 ? 1.0 : 0.85;
    for (let x = startX; x < w; x += effectiveStep) {
      for (let y = startY; y < h; y += effectiveStep) {
        ctx.rect(x - dotRadius, y - dotRadius, dotRadius * 2, dotRadius * 2);
      }
    }

    ctx.fill();
    ctx.restore();
  }

  private renderWires() {
    const { ctx } = this;

    for (const w of this.wires) {
      ctx.save();
      let strokeColor = '#854d0e'; // Marrón L1 (norma IEC)
      let lineWidth = 2;

      // Base color by wire type
      if (w.type === 'phase' || w.type === 'phase_l1') strokeColor = '#854d0e'; // Marrón
      else if (w.type === 'phase_l2') strokeColor = '#0f172a'; // Negro L2
      else if (w.type === 'phase_l3') strokeColor = '#dc2626'; // Rojo L3
      else if (w.type === 'neutral') strokeColor = '#0284c7'; // Azul Celeste N
      else if (w.type === 'pe') strokeColor = '#16a34a'; // Verde PE
      else if (w.type === 'dc_pos') strokeColor = '#dc2626'; // Rojo CC (+)
      else if (w.type === 'dc_neg') strokeColor = '#1e3a8a'; // Azul Marino CC (-)

      // Simulation Potential Glowing Colors
      if (this.isSimulation) {
        if (this.simulationResult.shortCircuit) {
          strokeColor = '#ef4444';
          lineWidth = 3;
        } else if (w.potential === 'L1') {
          strokeColor = '#b91c1c'; // Energized Phase L1
          lineWidth = 2.5;
        } else if (w.potential === 'L2') {
          strokeColor = '#475569'; // Energized Phase L2
          lineWidth = 2.5;
        } else if (w.potential === 'L3') {
          strokeColor = '#f87171'; // Energized Phase L3
          lineWidth = 2.5;
        } else if (w.potential === 'N') {
          strokeColor = '#06b6d4'; // Energized Neutral
          lineWidth = 2.5;
        } else if (w.potential === 'DC_POS') {
          strokeColor = '#ea580c';
          lineWidth = 2.5;
        } else if (w.potential === 'DC_NEG') {
          strokeColor = '#3b82f6';
          lineWidth = 2.5;
        } else if (
          w.potential === 'CAP_L1' ||
          w.potential === 'CAP_L2' ||
          w.potential === 'CAP_L3'
        ) {
          strokeColor = '#f59e0b'; // Línea desfasada por capacitor
          lineWidth = 2.5;
        } else if (w.potential === 'CAP_N') {
          strokeColor = '#38bdf8';
          lineWidth = 2.5;
        }
      }

      const isSelected = this.selectedWires.has(w) && !this.isSimulation;
      if (isSelected) {
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 3.5;
      } else {
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = lineWidth;
      }

      // Draw path
      ctx.beginPath();
      for (let i = 0; i < w.points.length; i++) {
        const pt = w.points[i];
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }

      if (w.type === 'pe' && !isSelected && !this.isSimulation) {
        // Cable de Protección PE: punteado bimetálico/normativo Verde y Amarillo alternado
        ctx.strokeStyle = '#16a34a'; // Verde base
        ctx.lineWidth = lineWidth;
        ctx.setLineDash([7, 7]);
        ctx.stroke();

        ctx.strokeStyle = '#eab308'; // Amarillo alternado
        ctx.lineDashOffset = 7;
        ctx.stroke();
      } else {
        ctx.stroke();
      }

      if (isSelected) {
        ctx.fillStyle = '#2563eb';
        for (const pt of w.points) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Render true junction dots (T-junctions and derivations only, no crossovers)
    this.renderJunctionDots();
  }

  public getActiveJunctionNodes(): Point[] {
    if (this.cachedJunctionNodes !== null) {
      return this.cachedJunctionNodes;
    }

    const junctions: Point[] = [];
    const hasJunction = (p: Point) => junctions.some((j) => Grid.pointsEqual(j, p, 4));

    // 1. Check each wire endpoint to see if it lands on another wire or meets 3+ wires (auto-junctions)
    for (let i = 0; i < this.wires.length; i++) {
      const w1 = this.wires[i];
      if (w1.points.length === 0) continue;
      const endpoints = [w1.points[0], w1.points[w1.points.length - 1]];

      for (const ep of endpoints) {
        // Skip if explicitly suppressed by the user
        if (this.suppressedNodes.some((sn) => Grid.pointsEqual(sn, ep, 4))) continue;

        let connections = 0;
        let isInteriorTouch = false;

        for (let j = 0; j < this.wires.length; j++) {
          const w2 = this.wires[j];
          for (let s = 0; s < w2.points.length - 1; s++) {
            const p1 = w2.points[s];
            const p2 = w2.points[s + 1];
            if (Grid.pointToSegmentDistance(ep, p1, p2) < 3) {
              connections++;
              const isAtEndpoint = Grid.pointsEqual(ep, p1, 3) || Grid.pointsEqual(ep, p2, 3);
              if (!isAtEndpoint) {
                isInteriorTouch = true;
              }
            }
          }
        }

        if (isInteriorTouch || connections >= 3) {
          if (!hasJunction(ep)) {
            junctions.push({ ...ep });
          }
        }
      }
    }

    // 2. Add manual nodes placed by the user
    for (const mn of this.manualNodes) {
      if (!hasJunction(mn)) {
        junctions.push({ ...mn });
      }
    }

    this.cachedJunctionNodes = junctions;
    return junctions;
  }

  public toggleJunctionNode(worldPos: Point, screenPos?: Point) {
    this.saveSnapshot();
    const snapped = Grid.snapPoint(worldPos);
    const activeNodes = this.getActiveJunctionNodes();
    const existingIndex = activeNodes.findIndex((n) => {
      if (screenPos) {
        const s = this.grid.worldToScreen(n.x, n.y);
        if (Math.hypot(s.x - screenPos.x, s.y - screenPos.y) <= 26) return true;
      }
      return Math.hypot(n.x - worldPos.x, n.y - worldPos.y) <= 14 || Grid.pointsEqual(n, snapped, 8);
    });

    if (existingIndex >= 0) {
      // Junction exists -> DELETE IT (User clicks on node to remove it)
      const existing = activeNodes[existingIndex];
      const manualIdx = this.manualNodes.findIndex((mn) => Grid.pointsEqual(mn, existing, 8));
      if (manualIdx >= 0) {
        this.manualNodes.splice(manualIdx, 1);
      } else {
        // It's an auto-detected junction, suppress it
        if (!this.suppressedNodes.some((sn) => Grid.pointsEqual(sn, existing, 6))) {
          this.suppressedNodes.push({ ...existing });
        }
      }
    } else {
      // Junction does NOT exist -> CREATE IT (User clicks where there's no node)
      const suppIdx = this.suppressedNodes.findIndex((sn) => Grid.pointsEqual(sn, snapped, 8));
      if (suppIdx >= 0) {
        // If it was suppressed, un-suppress it
        this.suppressedNodes.splice(suppIdx, 1);
      } else {
        // Add manual node
        this.manualNodes.push({ ...snapped });
      }
    }

    this.invalidateJunctionCache();

    if (this.isSimulation) {
      this.stepSimulation();
    }
    this.render();
  }

  private renderJunctionDots() {
    const { ctx } = this;
    const junctions = this.getActiveJunctionNodes();

    ctx.save();
    for (const j of junctions) {
      let dotColor = '#854d0e';
      for (const w of this.wires) {
        if (
          w.points.some((p) => Grid.pointsEqual(p, j, 4)) ||
          w.points.slice(0, -1).some((p1, idx) => Grid.pointToSegmentDistance(j, p1, w.points[idx + 1]) < 3.5)
        ) {
          if (this.isSimulation) {
            if (w.potential === 'L1') dotColor = '#b91c1c';
            else if (w.potential === 'L2') dotColor = '#475569';
            else if (w.potential === 'L3') dotColor = '#f87171';
            else if (w.potential === 'N') dotColor = '#06b6d4';
            else if (w.potential === 'DC_POS') dotColor = '#ea580c';
            else if (w.potential === 'DC_NEG') dotColor = '#3b82f6';
            else if (
              w.potential === 'CAP_L1' ||
              w.potential === 'CAP_L2' ||
              w.potential === 'CAP_L3'
            ) {
              dotColor = '#f59e0b';
            } else if (w.potential === 'CAP_N') dotColor = '#38bdf8';
            else if (this.simulationResult.shortCircuit) dotColor = '#ef4444';
          } else {
            if (w.type === 'phase' || w.type === 'phase_l1') dotColor = '#854d0e';
            else if (w.type === 'phase_l2') dotColor = '#0f172a';
            else if (w.type === 'phase_l3') dotColor = '#dc2626';
            else if (w.type === 'neutral') dotColor = '#0284c7';
            else if (w.type === 'pe') dotColor = '#16a34a';
            else if (w.type === 'dc_pos') dotColor = '#dc2626';
            else if (w.type === 'dc_neg') dotColor = '#1e3a8a';
          }
          break;
        }
      }

      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(j.x, j.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
