import type { CircuitComponent, Wire, PotentialType, SimulationResult, Point } from './types';
import { Grid } from './Grid';

interface ElectricalNode {
  id: string;
  points: Point[];
  potential: PotentialType;
}

export class SimulationEngine {
  public static solve(
    components: CircuitComponent[],
    wires: Wire[],
    currentActiveCoils?: string[],
    manualNodes?: Point[],
    suppressedNodes?: Point[]
  ): SimulationResult {
    let shortCircuit = false;
    let shortCircuitMessage = '';
    let shortCircuitLocation: Point | undefined;
    // Inicializar con las bobinas que ya estaban activas para permitir autoretención
    const activeCoils = new Set<string>(currentActiveCoils || []);

    // Asegurar que componentes con memoria biestable, telerruptor o temporizador horario activo retengan sus contactos
    for (const comp of components) {
      if (comp.type === 'bistable_coil' && comp.state.bistableSet) {
        activeCoils.add(comp.tag);
      } else if (comp.type === 'step_relay' && comp.state.stepRelayActive) {
        activeCoils.add(comp.tag);
      } else if (comp.type === 'timer' && comp.state.timerActive) {
        activeCoils.add(comp.tag);
      }
    }

    // Reset potentials
    for (const comp of components) {
      for (const t of comp.terminals) {
        t.potential = 'NONE';
      }
      if (comp.type === 'coil' || comp.type === 'pilot_light') {
        comp.state.energized = activeCoils.has(comp.tag);
      } else if (comp.type === 'transformer' || comp.type === 'transformer_III' || comp.type === 'capacitor') {
        comp.state.energized = false;
      } else if (comp.type.startsWith('motor_')) {
        comp.state.energized = false;
        comp.state.motorConnection = undefined;
        comp.state.motorSpeed = undefined;
      }
    }
    for (const w of wires) {
      w.potential = 'NONE';
    }

    // Iterate up to 6 cycles to allow relay logic propagation & self-holding (enclavamiento)
    for (let cycle = 0; cycle < 6; cycle++) {
      // 1. Identify all equipotential clusters (nets)
      const clusters = this.buildEquipotentialClusters(
        components,
        wires,
        activeCoils,
        manualNodes,
        suppressedNodes
      );

      // 2. Inject source potentials into clusters
      for (const comp of components) {
        if (comp.type.startsWith('source_') || comp.type.startsWith('power_') || comp.type === 'ground') {
          for (const t of comp.terminals) {
            let srcPot: PotentialType = 'NONE';
            if (t.name === 'L' || t.name === 'L1') srcPot = 'L1';
            else if (t.name === 'L2') srcPot = 'L2';
            else if (t.name === 'L3') srcPot = 'L3';
            else if (t.name === 'N') srcPot = 'N';
            else if (t.name === 'PE') srcPot = 'PE';
            else if (t.name === '+') srcPot = 'DC_POS';
            else if (t.name === '-') srcPot = 'DC_NEG';

            if (srcPot !== 'NONE') {
              const pt = { x: comp.x + t.relX, y: comp.y + t.relY };
              const cluster = this.findClusterForPoint(clusters, pt);
              if (cluster) {
                if (cluster.potential === 'NONE') {
                  cluster.potential = srcPot;
                } else if (cluster.potential !== srcPot) {
                  // Conflicting potentials = short circuit!
                  if (
                    (cluster.potential.startsWith('L') && (srcPot === 'N' || srcPot === 'PE' || (srcPot.startsWith('L') && srcPot !== cluster.potential))) ||
                    ((cluster.potential === 'N' || cluster.potential === 'PE') && srcPot.startsWith('L')) ||
                    (cluster.potential === 'DC_POS' && srcPot === 'DC_NEG') ||
                    (cluster.potential === 'DC_NEG' && srcPot === 'DC_POS')
                  ) {
                    shortCircuit = true;
                    shortCircuitMessage = `¡Cortocircuito detectado entre ${cluster.potential} y ${srcPot}!`;
                    shortCircuitLocation = { ...pt };
                  }
                }
              }
            }
          }
        }
      }

      // 2b. Evaluate transformers as secondary sources
      for (const comp of components) {
        if (comp.type === 'transformer') {
          const t1 = comp.terminals.find((t) => t.id === '1');
          const t2 = comp.terminals.find((t) => t.id === '2');
          const t3 = comp.terminals.find((t) => t.id === '3');
          const t4 = comp.terminals.find((t) => t.id === '4');
          if (t1 && t2 && t3 && t4) {
            const pt1 = { x: comp.x + t1.relX, y: comp.y + t1.relY };
            const pt2 = { x: comp.x + t2.relX, y: comp.y + t2.relY };
            const pt3 = { x: comp.x + t3.relX, y: comp.y + t3.relY };
            const pt4 = { x: comp.x + t4.relX, y: comp.y + t4.relY };

            const c1 = this.findClusterForPoint(clusters, pt1);
            const c2 = this.findClusterForPoint(clusters, pt2);
            const c3 = this.findClusterForPoint(clusters, pt3);
            const c4 = this.findClusterForPoint(clusters, pt4);

            const pot1 = c1 ? c1.potential : 'NONE';
            const pot2 = c2 ? c2.potential : 'NONE';
            const pot3 = c3 ? c3.potential : 'NONE';
            const pot4 = c4 ? c4.potential : 'NONE';

            // Primario alimentado (1-2)
            const isPrimPhaseDiff =
              (pot1.startsWith('L') && pot2 === 'N') ||
              (pot1 === 'N' && pot2.startsWith('L')) ||
              (pot1.startsWith('L') && pot2.startsWith('L') && pot1 !== pot2);
            const isPrimDcDiff =
              (pot1 === 'DC_POS' && pot2 === 'DC_NEG') ||
              (pot1 === 'DC_NEG' && pot2 === 'DC_POS');
            const isPrimEnergized = isPrimPhaseDiff || isPrimDcDiff;

            // Secundario alimentado (3-4 reversible)
            const isSecPhaseDiff =
              (pot3.startsWith('L') && pot4 === 'N') ||
              (pot3 === 'N' && pot4.startsWith('L')) ||
              (pot3.startsWith('L') && pot4.startsWith('L') && pot3 !== pot4);
            const isSecDcDiff =
              (pot3 === 'DC_POS' && pot4 === 'DC_NEG') ||
              (pot3 === 'DC_NEG' && pot4 === 'DC_POS');
            const isSecEnergized = !isPrimEnergized && (isSecPhaseDiff || isSecDcDiff);

            comp.state.energized = isPrimEnergized || isSecEnergized;

            if (isPrimEnergized) {
              if (c3 && c4 && c3 === c4) {
                shortCircuit = true;
                shortCircuitMessage = `¡Cortocircuito directo entre bornes secundarios del transformador ${comp.tag}!`;
                shortCircuitLocation = { ...pt3 };
              } else {
                if (c3) {
                  if (c3.potential === 'NONE') c3.potential = 'L1';
                  else if (c3.potential === 'N' || c3.potential === 'DC_NEG') {
                    shortCircuit = true;
                    shortCircuitMessage = `¡Cortocircuito detectado en secundario del transformador ${comp.tag} (L1 y ${c3.potential})!`;
                    shortCircuitLocation = { ...pt3 };
                  }
                }
                if (c4) {
                  if (c4.potential === 'NONE') c4.potential = 'N';
                  else if (c4.potential.startsWith('L') || c4.potential === 'DC_POS') {
                    shortCircuit = true;
                    shortCircuitMessage = `¡Cortocircuito detectado en secundario del transformador ${comp.tag} (N y ${c4.potential})!`;
                    shortCircuitLocation = { ...pt4 };
                  }
                }
              }
            } else if (isSecEnergized) {
              if (c1 && c2 && c1 === c2) {
                shortCircuit = true;
                shortCircuitMessage = `¡Cortocircuito directo entre bornes primarios del transformador ${comp.tag}!`;
                shortCircuitLocation = { ...pt1 };
              } else {
                if (c1) {
                  if (c1.potential === 'NONE') c1.potential = 'L1';
                  else if (c1.potential === 'N' || c1.potential === 'DC_NEG') {
                    shortCircuit = true;
                    shortCircuitMessage = `¡Cortocircuito en primario del transformador ${comp.tag}!`;
                    shortCircuitLocation = { ...pt1 };
                  }
                }
                if (c2) {
                  if (c2.potential === 'NONE') c2.potential = 'N';
                  else if (c2.potential.startsWith('L') || c2.potential === 'DC_POS') {
                    shortCircuit = true;
                    shortCircuitMessage = `¡Cortocircuito en primario del transformador ${comp.tag}!`;
                    shortCircuitLocation = { ...pt2 };
                  }
                }
              }
            }
          }
        } else if (comp.type === 'transformer_III') {
          const t1 = comp.terminals.find((t) => t.id === '1');
          const t2 = comp.terminals.find((t) => t.id === '2');
          const t3 = comp.terminals.find((t) => t.id === '3');
          const t4 = comp.terminals.find((t) => t.id === '4');
          const t5 = comp.terminals.find((t) => t.id === '5');
          const t6 = comp.terminals.find((t) => t.id === '6');
          if (t1 && t2 && t3 && t4 && t5 && t6) {
            const pt1 = { x: comp.x + t1.relX, y: comp.y + t1.relY };
            const pt2 = { x: comp.x + t2.relX, y: comp.y + t2.relY };
            const pt3 = { x: comp.x + t3.relX, y: comp.y + t3.relY };
            const c1 = this.findClusterForPoint(clusters, pt1);
            const c2 = this.findClusterForPoint(clusters, pt2);
            const c3 = this.findClusterForPoint(clusters, pt3);
            const pot1 = c1 ? c1.potential : 'NONE';
            const pot2 = c2 ? c2.potential : 'NONE';
            const pot3 = c3 ? c3.potential : 'NONE';

            const is3Phase =
              pot1.startsWith('L') &&
              pot2.startsWith('L') &&
              pot3.startsWith('L') &&
              pot1 !== pot2 &&
              pot2 !== pot3 &&
              pot1 !== pot3;

            comp.state.energized = is3Phase;

            if (is3Phase) {
              const pt4 = { x: comp.x + t4.relX, y: comp.y + t4.relY };
              const pt5 = { x: comp.x + t5.relX, y: comp.y + t5.relY };
              const pt6 = { x: comp.x + t6.relX, y: comp.y + t6.relY };
              const c4 = this.findClusterForPoint(clusters, pt4);
              const c5 = this.findClusterForPoint(clusters, pt5);
              const c6 = this.findClusterForPoint(clusters, pt6);

              if (c4) {
                if (c4.potential === 'NONE') c4.potential = 'L1';
                else if (c4.potential !== 'L1') {
                  shortCircuit = true;
                  shortCircuitMessage = `¡Cortocircuito en secundario trifásico de ${comp.tag}!`;
                  shortCircuitLocation = { ...pt4 };
                }
              }
              if (c5) {
                if (c5.potential === 'NONE') c5.potential = 'L2';
                else if (c5.potential !== 'L2') {
                  shortCircuit = true;
                  shortCircuitMessage = `¡Cortocircuito en secundario trifásico de ${comp.tag}!`;
                  shortCircuitLocation = { ...pt5 };
                }
              }
              if (c6) {
                if (c6.potential === 'NONE') c6.potential = 'L3';
                else if (c6.potential !== 'L3') {
                  shortCircuit = true;
                  shortCircuitMessage = `¡Cortocircuito en secundario trifásico de ${comp.tag}!`;
                  shortCircuitLocation = { ...pt6 };
                }
              }
            }
          }
        }
      }

      // 2c. Evaluate capacitors (-C): propagate phase-shifted potential (CAP_L1/L2/L3/N)
      for (const comp of components) {
        if (comp.type === 'capacitor' && comp.terminals.length >= 2) {
          const t1 = comp.terminals[0];
          const t2 = comp.terminals[1];
          const c1 = this.findClusterForPoint(clusters, { x: comp.x + t1.relX, y: comp.y + t1.relY });
          const c2 = this.findClusterForPoint(clusters, { x: comp.x + t2.relX, y: comp.y + t2.relY });
          if (c1 && c2 && c1 !== c2) {
            const capFrom1 = this.toCapPotential(c1.potential);
            const capFrom2 = this.toCapPotential(c2.potential);
            if (capFrom1 !== 'NONE' && c2.potential === 'NONE') {
              c2.potential = capFrom1;
              comp.state.energized = true;
            } else if (capFrom2 !== 'NONE' && c1.potential === 'NONE') {
              c1.potential = capFrom2;
              comp.state.energized = true;
            } else if (c1.potential !== 'NONE' && c2.potential !== 'NONE' && c1.potential !== c2.potential) {
              comp.state.energized = true;
            }
          }
        }
      }

      // 3. Assign potentials to terminals and wire segments
      for (const comp of components) {
        for (const t of comp.terminals) {
          const pt = { x: comp.x + t.relX, y: comp.y + t.relY };
          const cluster = this.findClusterForPoint(clusters, pt);
          t.potential = cluster ? cluster.potential : 'NONE';
        }
        // Si el transformador está energizado pero sus bornes de salida no tienen cables conectados aún, reflejar tensión en el borne
        if (comp.type === 'transformer' && comp.state.energized) {
          const t1 = comp.terminals.find((t) => t.id === '1');
          const t2 = comp.terminals.find((t) => t.id === '2');
          const t3 = comp.terminals.find((t) => t.id === '3');
          const t4 = comp.terminals.find((t) => t.id === '4');
          if (t1 && t2 && t3 && t4) {
            const isPrim = (t1.potential.startsWith('L') && t2.potential === 'N') || (t1.potential === 'N' && t2.potential.startsWith('L')) || (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            if (isPrim) {
              if (t3.potential === 'NONE') t3.potential = 'L1';
              if (t4.potential === 'NONE') t4.potential = 'N';
            } else {
              if (t1.potential === 'NONE') t1.potential = 'L1';
              if (t2.potential === 'NONE') t2.potential = 'N';
            }
          }
        } else if (comp.type === 'transformer_III' && comp.state.energized) {
          const t4 = comp.terminals.find((t) => t.id === '4');
          const t5 = comp.terminals.find((t) => t.id === '5');
          const t6 = comp.terminals.find((t) => t.id === '6');
          if (t4 && t4.potential === 'NONE') t4.potential = 'L1';
          if (t5 && t5.potential === 'NONE') t5.potential = 'L2';
          if (t6 && t6.potential === 'NONE') t6.potential = 'L3';
        }
      }

      for (const w of wires) {
        if (w.points.length > 0) {
          const cluster = this.findClusterForPoint(clusters, w.points[0]);
          w.potential = cluster ? cluster.potential : 'NONE';
        }
      }

      // 4. Evaluate loads (Coils and Pilot Lights)
      let coilStateChanged = false;

      for (const comp of components) {
        if (comp.type === 'coil') {
          const t1 = comp.terminals.find((t) => t.id === 'A1');
          const t2 = comp.terminals.find((t) => t.id === 'A2');
          if (t1 && t2) {
            const isPhaseDiff =
              (t1.potential.startsWith('L') && t2.potential === 'N') ||
              (t1.potential === 'N' && t2.potential.startsWith('L')) ||
              (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            const isDcDiff =
              (t1.potential === 'DC_POS' && t2.potential === 'DC_NEG') ||
              (t1.potential === 'DC_NEG' && t2.potential === 'DC_POS');

            const hasPotentialDiff = isPhaseDiff || isDcDiff;
            comp.state.energized = hasPotentialDiff;

            const wasActive = activeCoils.has(comp.tag);
            if (hasPotentialDiff && !wasActive) {
              activeCoils.add(comp.tag);
              coilStateChanged = true;
            } else if (!hasPotentialDiff && wasActive) {
              if (!this.hasOtherEnergizedCoilWithSameTag(components, comp)) {
                activeCoils.delete(comp.tag);
                coilStateChanged = true;
              }
            }
          }
        } else if (
          comp.type === 'connection_timer' ||
          comp.type === 'disconnection_timer' ||
          comp.type === 'disconnect_connection_timer'
        ) {
          const t1 = comp.terminals.find((t) => t.id === 'A1');
          const t2 = comp.terminals.find((t) => t.id === 'A2');
          if (t1 && t2) {
            const isPhaseDiff =
              (t1.potential.startsWith('L') && t2.potential === 'N') ||
              (t1.potential === 'N' && t2.potential.startsWith('L')) ||
              (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            const isDcDiff =
              (t1.potential === 'DC_POS' && t2.potential === 'DC_NEG') ||
              (t1.potential === 'DC_NEG' && t2.potential === 'DC_POS');

            const hasPotentialDiff = isPhaseDiff || isDcDiff;
            comp.state.energized = hasPotentialDiff;

            // En relé a la desconexión (TOF), al recibir tensión se arma inmediatamente
            if (comp.type === 'disconnection_timer' && hasPotentialDiff) {
              comp.state.timerActive = true;
              comp.state.timeElapsed = 0;
            }

            // Los contactos auxiliares estándar (-KM/-KT) responden de forma INSTANTÁNEA a la excitación A1-A2
            const wasActive = activeCoils.has(comp.tag);
            if (hasPotentialDiff && !wasActive) {
              activeCoils.add(comp.tag);
              coilStateChanged = true;
            } else if (!hasPotentialDiff && wasActive) {
              const otherCoilEnergized = components.some(
                (c) =>
                  c !== comp &&
                  c.tag === comp.tag &&
                  (c.type === 'coil' ||
                    c.type === 'connection_timer' ||
                    c.type === 'disconnection_timer' ||
                    c.type === 'disconnect_connection_timer' ||
                    c.type === 'step_relay' ||
                    c.type === 'bistable_coil') &&
                  Boolean(c.state.energized)
              );
              if (!otherCoilEnergized) {
                activeCoils.delete(comp.tag);
                coilStateChanged = true;
              }
            }
          }
        } else if (comp.type === 'timer') {
          // Relé programador horario semanal
          const t1 = comp.terminals.find((t) => t.id === 'A1');
          const t2 = comp.terminals.find((t) => t.id === 'A2');
          if (t1 && t2) {
            const isPhaseDiff =
              (t1.potential.startsWith('L') && t2.potential === 'N') ||
              (t1.potential === 'N' && t2.potential.startsWith('L')) ||
              (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            const isDcDiff =
              (t1.potential === 'DC_POS' && t2.potential === 'DC_NEG') ||
              (t1.potential === 'DC_NEG' && t2.potential === 'DC_POS');
            comp.state.energized = isPhaseDiff || isDcDiff;
          }
          if (comp.state.timerActive) {
            if (!activeCoils.has(comp.tag)) {
              activeCoils.add(comp.tag);
              coilStateChanged = true;
            }
          } else {
            if (activeCoils.has(comp.tag)) {
              activeCoils.delete(comp.tag);
              coilStateChanged = true;
            }
          }
        } else if (comp.type === 'step_relay') {
          // Telerruptor / Relé de pasos:
          // Un impulso (flanco de subida en A1-A2) conmuta el mecanismo de trinquete (stepRelayActive).
          // La bobina física se energiza solo mientras hay tensión presente en A1-A2.
          // Los contactos auxiliares asociados (-K) permanecen cerrados/abiertos según stepRelayActive.
          const t1 = comp.terminals.find((t) => t.id === 'A1');
          const t2 = comp.terminals.find((t) => t.id === 'A2');
          if (t1 && t2) {
            const isPhaseDiff =
              (t1.potential.startsWith('L') && t2.potential === 'N') ||
              (t1.potential === 'N' && t2.potential.startsWith('L')) ||
              (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            const isDcDiff =
              (t1.potential === 'DC_POS' && t2.potential === 'DC_NEG') ||
              (t1.potential === 'DC_NEG' && t2.potential === 'DC_POS');

            const hasPotentialDiff = isPhaseDiff || isDcDiff;
            comp.state.energized = hasPotentialDiff;

            // Detección de flanco de subida únicamente en el primer ciclo de este paso
            if (cycle === 0) {
              if (hasPotentialDiff && !comp.state.prevEnergized) {
                comp.state.stepRelayActive = !comp.state.stepRelayActive;
                coilStateChanged = true;
              }
              comp.state.prevEnergized = hasPotentialDiff;
            }

            if (comp.state.stepRelayActive) {
              if (!activeCoils.has(comp.tag)) {
                activeCoils.add(comp.tag);
                coilStateChanged = true;
              }
            } else {
              if (activeCoils.has(comp.tag)) {
                activeCoils.delete(comp.tag);
                coilStateChanged = true;
              }
            }
          }
        } else if (comp.type === 'bistable_coil') {
          // A1 = Set (enclava), B1 = Reset (desenclava), A2 = Común retorno
          const tA1 = comp.terminals.find((t) => t.id === 'A1');
          const tB1 = comp.terminals.find((t) => t.id === 'B1');
          const tA2 = comp.terminals.find((t) => t.id === 'A2');
          if (tA2) {
            const checkDiff = (t: typeof tA2) => {
              if (!t) return false;
              const isPhase =
                (t.potential.startsWith('L') && tA2.potential === 'N') ||
                (t.potential === 'N' && tA2.potential.startsWith('L')) ||
                (t.potential.startsWith('L') && tA2.potential.startsWith('L') && t.potential !== tA2.potential);
              const isDc =
                (t.potential === 'DC_POS' && tA2.potential === 'DC_NEG') ||
                (t.potential === 'DC_NEG' && tA2.potential === 'DC_POS');
              return isPhase || isDc;
            };

            const setPulses = tA1 ? checkDiff(tA1) : false;
            const resetPulses = tB1 ? checkDiff(tB1) : false;

            comp.state.energized = setPulses || resetPulses;

            if (setPulses && !comp.state.bistableSet) {
              comp.state.bistableSet = true;
              coilStateChanged = true;
            } else if (resetPulses && comp.state.bistableSet) {
              comp.state.bistableSet = false;
              coilStateChanged = true;
            }

            if (comp.state.bistableSet) {
              if (!activeCoils.has(comp.tag)) {
                activeCoils.add(comp.tag);
                coilStateChanged = true;
              }
            } else {
              if (activeCoils.has(comp.tag)) {
                activeCoils.delete(comp.tag);
                coilStateChanged = true;
              }
            }
          }
        } else if (comp.type === 'pilot_light' || comp.type === 'buzzer' || comp.type === 'ring') {
          const t1 = comp.terminals.find((t) => t.id === 'X1');
          const t2 = comp.terminals.find((t) => t.id === 'X2');
          if (t1 && t2) {
            const isPhaseDiff =
              (t1.potential.startsWith('L') && t2.potential === 'N') ||
              (t1.potential === 'N' && t2.potential.startsWith('L')) ||
              (t1.potential.startsWith('L') && t2.potential.startsWith('L') && t1.potential !== t2.potential);
            const isDcDiff =
              (t1.potential === 'DC_POS' && t2.potential === 'DC_NEG') ||
              (t1.potential === 'DC_NEG' && t2.potential === 'DC_POS');

            comp.state.energized = isPhaseDiff || isDcDiff;
          }
        } else if (comp.type === 'motor_3p') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tV1 = comp.terminals.find((t) => t.id === 'V1');
          const tW1 = comp.terminals.find((t) => t.id === 'W1');
          if (tU1 && tV1 && tW1) {
            const pU = tU1.potential;
            const pV = tV1.potential;
            const pW = tW1.potential;
            const is3Phase =
              pU.startsWith('L') &&
              pV.startsWith('L') &&
              pW.startsWith('L') &&
              pU !== pV &&
              pV !== pW &&
              pU !== pW;

            comp.state.energized = is3Phase;
            if (is3Phase) {
              if (
                (pU === 'L1' && pV === 'L2' && pW === 'L3') ||
                (pU === 'L2' && pV === 'L3' && pW === 'L1') ||
                (pU === 'L3' && pV === 'L1' && pW === 'L2')
              ) {
                comp.state.direction = 'CW';
              } else {
                comp.state.direction = 'CCW';
              }
            }
          }
        } else if (comp.type === 'motor_3p_star_delta') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tV1 = comp.terminals.find((t) => t.id === 'V1');
          const tW1 = comp.terminals.find((t) => t.id === 'W1');
          const tW2 = comp.terminals.find((t) => t.id === 'W2');
          const tU2 = comp.terminals.find((t) => t.id === 'U2');
          const tV2 = comp.terminals.find((t) => t.id === 'V2');

          if (tU1 && tV1 && tW1 && tW2 && tU2 && tV2) {
            const pU1 = tU1.potential;
            const pV1 = tV1.potential;
            const pW1 = tW1.potential;
            const pW2 = tW2.potential;
            const pU2 = tU2.potential;
            const pV2 = tV2.potential;

            const has3PhasesTop =
              this.isDirectPhase(pU1) &&
              this.isDirectPhase(pV1) &&
              this.isDirectPhase(pW1) &&
              pU1 !== pV1 &&
              pV1 !== pW1 &&
              pU1 !== pW1;

            const has3PhasesBottom =
              this.isDirectPhase(pW2) &&
              this.isDirectPhase(pU2) &&
              this.isDirectPhase(pV2) &&
              pW2 !== pU2 &&
              pU2 !== pV2 &&
              pW2 !== pV2;

            const clusterU1 = this.findClusterForPoint(clusters, { x: comp.x + tU1.relX, y: comp.y + tU1.relY });
            const clusterV1 = this.findClusterForPoint(clusters, { x: comp.x + tV1.relX, y: comp.y + tV1.relY });
            const clusterW1 = this.findClusterForPoint(clusters, { x: comp.x + tW1.relX, y: comp.y + tW1.relY });
            const clusterW2 = this.findClusterForPoint(clusters, { x: comp.x + tW2.relX, y: comp.y + tW2.relY });
            const clusterU2 = this.findClusterForPoint(clusters, { x: comp.x + tU2.relX, y: comp.y + tU2.relY });
            const clusterV2 = this.findClusterForPoint(clusters, { x: comp.x + tV2.relX, y: comp.y + tV2.relY });

            const isStarBottom =
              has3PhasesTop &&
              Boolean(
                clusterW2 &&
                clusterU2 &&
                clusterV2 &&
                clusterW2 === clusterU2 &&
                clusterU2 === clusterV2 &&
                (clusterW2.potential === 'NONE' || clusterW2.potential === 'N')
              );

            const isStarTop =
              has3PhasesBottom &&
              Boolean(
                clusterU1 &&
                clusterV1 &&
                clusterW1 &&
                clusterU1 === clusterV1 &&
                clusterV1 === clusterW1 &&
                (clusterU1.potential === 'NONE' || clusterU1.potential === 'N')
              );

            const isStar = isStarBottom || isStarTop;
            const isDelta =
              has3PhasesTop &&
              has3PhasesBottom &&
              pU1 !== pU2 &&
              pV1 !== pV2 &&
              pW1 !== pW2;

            const isEnergized = isStar || isDelta;
            comp.state.energized = isEnergized;
            comp.state.motorConnection = isDelta ? 'delta' : isStar ? 'star' : undefined;
            comp.state.motorSpeed = isDelta ? 'high' : isStar ? 'low' : undefined;

            if (isEnergized) {
              const pA = isStarTop ? pU2 : pU1;
              const pB = isStarTop ? pV2 : pV1;
              const pC = isStarTop ? pW2 : pW1;
              comp.state.direction = this.get3PhaseDirection(pA, pB, pC);
            }
          }
        } else if (comp.type === 'motor_1p') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tV1 = comp.terminals.find((t) => t.id === 'V1');
          if (tU1 && tV1) {
            const dir = this.evalSinglePhasePairDirection(tU1.potential, tV1.potential);
            comp.state.energized = dir !== null;
            if (dir) {
              comp.state.direction = dir;
            }
          }
        } else if (comp.type === 'motor_1p_4w') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tU2 = comp.terminals.find((t) => t.id === 'U2');
          const tV1 = comp.terminals.find((t) => t.id === 'V1');
          const tV2 = comp.terminals.find((t) => t.id === 'V2');

          if (tU1 && tU2 && tV1 && tV2) {
            // Soportar tanto bobinados verticales (U1-U2 y V1-V2) como horizontales (U1-V1 y U2-V2)
            const vertMain = this.evalSinglePhasePairDirection(tU1.potential, tU2.potential);
            const vertAux = this.evalSinglePhasePairDirection(tV1.potential, tV2.potential);
            const horizMain = this.evalSinglePhasePairDirection(tU1.potential, tV1.potential);
            const horizAux = this.evalSinglePhasePairDirection(tU2.potential, tV2.potential);

            if (vertMain && vertAux) {
              comp.state.energized = true;
              comp.state.direction = vertMain === vertAux ? 'CW' : 'CCW';
            } else if (horizMain && horizAux) {
              comp.state.energized = true;
              comp.state.direction = horizMain === horizAux ? 'CW' : 'CCW';
            } else {
              comp.state.energized = false;
            }
          }
        } else if (comp.type === 'motor_1p_3w') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tC1 = comp.terminals.find((t) => t.id === 'C1');
          const tZ1 = comp.terminals.find((t) => t.id === 'Z1');
          if (tU1 && tC1 && tZ1) {
            const dir = this.eval3WireCapacitorGroup(tU1.potential, tC1.potential, tZ1.potential);
            comp.state.energized = dir !== null;
            if (dir) {
              comp.state.direction = dir;
            }
          }
        } else if (comp.type === 'motor_1p_6w') {
          const tU1 = comp.terminals.find((t) => t.id === 'U1');
          const tC1 = comp.terminals.find((t) => t.id === 'C1');
          const tZ1 = comp.terminals.find((t) => t.id === 'Z1');
          const tU2 = comp.terminals.find((t) => t.id === 'U2');
          const tC2 = comp.terminals.find((t) => t.id === 'C2');
          const tZ2 = comp.terminals.find((t) => t.id === 'Z2');
          if (tU1 && tC1 && tZ1 && tU2 && tC2 && tZ2) {
            const dirLow = this.eval3WireCapacitorGroup(tU1.potential, tC1.potential, tZ1.potential);
            const dirHigh = this.eval3WireCapacitorGroup(tU2.potential, tC2.potential, tZ2.potential);
            if (dirHigh) {
              comp.state.energized = true;
              comp.state.direction = dirHigh;
              comp.state.motorSpeed = 'high';
            } else if (dirLow) {
              comp.state.energized = true;
              comp.state.direction = dirLow;
              comp.state.motorSpeed = 'low';
            } else {
              comp.state.energized = false;
              comp.state.motorSpeed = undefined;
            }
          }
        }
      }

      // If coils haven't changed in this cycle, the circuit has stabilized
      if (!coilStateChanged || shortCircuit) {
        break;
      }
    }

    // Synchronize energized state across all auxiliary contacts and power contactors
    for (const comp of components) {
      const isCoilActive = activeCoils.has(comp.tag);
      const isTripped = Boolean(comp.state.tripped) || Boolean(comp.state.pressed);
      if (comp.type.startsWith('contact_') || comp.type.startsWith('contactor_')) {
        comp.state.energized = isCoilActive;
      } else if (comp.type.startsWith('thermal_contact_')) {
        const tagTripped = components.some((c) => c.tag === comp.tag && Boolean(c.state.tripped));
        comp.state.energized = isTripped || tagTripped;
      } else if (comp.type === 'ondelay_no' || comp.type === 'ondelay_nc' || comp.type === 'ondelay_changeover') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
      } else if (comp.type === 'offdelay_no' || comp.type === 'offdelay_nc' || comp.type === 'offdelay_changeover') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
      } else if (comp.type === 'on_offdelay_no' || comp.type === 'on_offdelay_nc' || comp.type === 'on_offdelay_changeover') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnect_connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
      }
    }

    return {
      running: true,
      shortCircuit,
      shortCircuitMessage,
      shortCircuitLocation,
      activeCoils: Array.from(activeCoils),
    };
  }

  private static buildEquipotentialClusters(
    components: CircuitComponent[],
    wires: Wire[],
    activeCoils: Set<string>,
    manualNodes?: Point[],
    suppressedNodes?: Point[]
  ): ElectricalNode[] {
    const parent = new Map<string, string>();

    function key(p: Point): string {
      return `${Math.round(p.x)},${Math.round(p.y)}`;
    }

    function find(k: string): string {
      if (!parent.has(k)) parent.set(k, k);
      let root = k;
      while (root !== parent.get(root)) {
        root = parent.get(root)!;
      }
      let curr = k;
      while (curr !== root) {
        const nxt = parent.get(curr)!;
        parent.set(curr, root);
        curr = nxt;
      }
      return root;
    }

    function union(k1: string, k2: string) {
      const r1 = find(k1);
      const r2 = find(k2);
      if (r1 !== r2) {
        parent.set(r1, r2);
      }
    }

    // 1. Wire internal continuity: each consecutive point in a wire is connected
    for (const w of wires) {
      for (let i = 0; i < w.points.length - 1; i++) {
        union(key(w.points[i]), key(w.points[i + 1]));
      }
    }

    // 2. Wire intersections / T-junctions (conectar en extremos de cable salvo que el usuario lo haya suprimido)
    for (let i = 0; i < wires.length; i++) {
      if (wires[i].points.length === 0) continue;
      const endpoints = [wires[i].points[0], wires[i].points[wires[i].points.length - 1]];

      for (let j = 0; j < wires.length; j++) {
        if (i === j) continue;
        for (const pt of endpoints) {
          // Si el usuario eliminó explícitamente el nodo en esta posición, no conectar
          const isSuppressed = suppressedNodes?.some((sn) => Grid.pointsEqual(sn, pt, 4));
          if (isSuppressed) continue;

          for (let s = 0; s < wires[j].points.length - 1; s++) {
            const dist = Grid.pointToSegmentDistance(pt, wires[j].points[s], wires[j].points[s + 1]);
            if (dist < 3) {
              union(key(pt), key(wires[j].points[s]));
            }
          }
        }
      }
    }

    // 2b. Nodos de conexión manuales creados por el usuario
    if (manualNodes && manualNodes.length > 0) {
      for (const node of manualNodes) {
        const kNode = key(node);
        for (const w of wires) {
          for (let s = 0; s < w.points.length - 1; s++) {
            const dist = Grid.pointToSegmentDistance(node, w.points[s], w.points[s + 1]);
            if (dist < 3.5) {
              union(kNode, key(w.points[s]));
            }
          }
        }
      }
    }

    // 3. Connect terminals to wires that touch them
    for (const comp of components) {
      for (const t of comp.terminals) {
        const pt = { x: comp.x + t.relX, y: comp.y + t.relY };
        const kPt = key(pt);
        find(kPt);
        // Connect to any wire point or segment passing through this terminal
        for (const w of wires) {
          for (let s = 0; s < w.points.length - 1; s++) {
            const dist = Grid.pointToSegmentDistance(pt, w.points[s], w.points[s + 1]);
            if (dist < 3) {
              union(kPt, key(w.points[s]));
            }
          }
        }
      }
    }

    // 4. Closed switches / pushbuttons / contacts conductivity
    const trippedTags = new Set<string>();
    for (const c of components) {
      if (c.state.tripped) {
        trippedTags.add(c.tag);
      }
    }

    for (const comp of components) {
      const isCoilActive = activeCoils.has(comp.tag);

      if (
        comp.type === 'pushbutton_no' ||
        comp.type === 'switch_no' ||
        comp.type === 'pushbutton_emergency_no' ||
        comp.type === 'limit_no' ||
        comp.type === 'inductive_detector_no'
      ) {
        const isClosed = comp.state.pressed || comp.state.closed;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (
        comp.type === 'pushbutton_nc' ||
        comp.type === 'switch_nc' ||
        comp.type === 'pushbutton_emergency_nc' ||
        comp.type === 'limit_nc' ||
        comp.type === 'inductive_detector_nc'
      ) {
        const isOpen = comp.state.pressed || !comp.state.closed;
        if (!isOpen && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'fuse_I') {
        const isClosed = comp.state.closed !== false && !comp.state.fuseBlown;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type.startsWith('contactor_')) {
        // Contactores de potencia: se cierran ÚNICAMENTE si la bobina (-KM) está activa
        const isClosed = isCoilActive;
        comp.state.energized = isCoilActive;
        comp.state.closed = isCoilActive;
        if (isClosed) {
          const poles = comp.state.poles || 1;
          for (let p = 0; p < poles; p++) {
            const t1 = comp.terminals[p * 2];
            const t2 = comp.terminals[p * 2 + 1];
            if (t1 && t2) {
              const p1 = { x: comp.x + t1.relX, y: comp.y + t1.relY };
              const p2 = { x: comp.x + t2.relX, y: comp.y + t2.relY };
              union(key(p1), key(p2));
            }
          }
        }
      } else if (
        comp.type.startsWith('mcb_') ||
        comp.type.startsWith('motor_breaker_') ||
        comp.type.startsWith('rcd_')
      ) {
        // Disyuntores de protección (Termomagnéticas, Guardamotores, Diferenciales)
        const isClosed = Boolean(comp.state.closed) && !comp.state.tripped;
        if (isClosed) {
          const poles = comp.state.poles || Math.floor(comp.terminals.length / 2);
          for (let p = 0; p < poles; p++) {
            const t1 = comp.terminals[p * 2];
            const t2 = comp.terminals[p * 2 + 1];
            if (t1 && t2) {
              const p1 = { x: comp.x + t1.relX, y: comp.y + t1.relY };
              const p2 = { x: comp.x + t2.relX, y: comp.y + t2.relY };
              union(key(p1), key(p2));
            }
          }
        }
      } else if (comp.type === 'thermal_relay_3p') {
        // Relé térmico bimetálico 3P: las barras sensoras de potencia conducen siempre de 1 a 2, 3 a 4, 5 a 6
        for (let p = 0; p < 3; p++) {
          const t1 = comp.terminals[p * 2];
          const t2 = comp.terminals[p * 2 + 1];
          if (t1 && t2) {
            union(
              key({ x: comp.x + t1.relX, y: comp.y + t1.relY }),
              key({ x: comp.x + t2.relX, y: comp.y + t2.relY })
            );
          }
        }
      } else if (comp.type === 'thermal_contact_no') {
        // Contacto térmico NA (97-98): se cierra si la protección vinculada se dispara
        const isTripped = trippedTags.has(comp.tag) || Boolean(comp.state.tripped) || Boolean(comp.state.pressed);
        comp.state.energized = isTripped;
        if (isTripped && comp.terminals.length >= 2) {
          union(
            key({ x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY }),
            key({ x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY })
          );
        }
      } else if (comp.type === 'thermal_contact_nc') {
        // Contacto térmico NC (95-96): se abre si la protección vinculada se dispara
        const isTripped = trippedTags.has(comp.tag) || Boolean(comp.state.tripped) || Boolean(comp.state.pressed);
        comp.state.energized = isTripped;
        if (!isTripped && comp.terminals.length >= 2) {
          union(
            key({ x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY }),
            key({ x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY })
          );
        }
      } else if (comp.type === 'thermal_contact_no_nc') {
        // Contacto térmico doble: 0-1 (95-96 NC), 2-3 (97-98 NA)
        const isTripped = trippedTags.has(comp.tag) || Boolean(comp.state.tripped) || Boolean(comp.state.pressed);
        comp.state.energized = isTripped;
        if (!isTripped && comp.terminals.length >= 2) {
          union(
            key({ x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY }),
            key({ x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY })
          );
        }
        if (isTripped && comp.terminals.length >= 4) {
          union(
            key({ x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY }),
            key({ x: comp.x + comp.terminals[3].relX, y: comp.y + comp.terminals[3].relY })
          );
        }

      } else if (comp.type === 'contact_no' || comp.type === 'contact_no_1p') {
        const isClosed = isCoilActive || Boolean(comp.state.pressed) || Boolean(comp.state.closed);
        comp.state.energized = isCoilActive;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'contact_nc' || comp.type === 'contact_nc_1p') {
        const isClosed = !isCoilActive && !comp.state.pressed && comp.state.closed !== false;
        comp.state.energized = isCoilActive;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'ondelay_no') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        if (isActuated && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'ondelay_nc') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        const isClosed = !isActuated && comp.state.closed !== false;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'offdelay_no') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        if (isActuated && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'offdelay_nc') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        const isClosed = !isActuated && comp.state.closed !== false;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'on_offdelay_no') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnect_connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        if (isActuated && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'on_offdelay_nc') {
        const isActuated = components.some(
          (c) => c.tag === comp.tag && c.type === 'disconnect_connection_timer' && Boolean(c.state.timerActive)
        ) || Boolean(comp.state.pressed);
        comp.state.energized = isActuated;
        const isClosed = !isActuated && comp.state.closed !== false;
        if (isClosed && comp.terminals.length >= 2) {
          const p1 = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
          const p2 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(p1), key(p2));
        }
      } else if (comp.type === 'contact_no_nc') {
        // Polo 1 (izq, 0-1): NC (11-12), Polo 2 (der, 2-3): NA (23-24)
        const isActuated = isCoilActive || Boolean(comp.state.pressed);
        comp.state.energized = isCoilActive;
        const ncClosed = !isActuated;
        const naClosed = isActuated;
        if (ncClosed && comp.terminals.length >= 2) {
          union(
            key({ x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY }),
            key({ x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY })
          );
        }
        if (naClosed && comp.terminals.length >= 4) {
          union(
            key({ x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY }),
            key({ x: comp.x + comp.terminals[3].relX, y: comp.y + comp.terminals[3].relY })
          );
        }
      } else if (
        comp.type === 'contact_changeover' ||
        comp.type === 'ondelay_changeover' ||
        comp.type === 'offdelay_changeover' ||
        comp.type === 'on_offdelay_changeover'
      ) {
        // Changeover: 0 = COM (relX: 20, relY: 0), 1 = NC (relX: 0, relY: 80), 2 = NA (relX: 40, relY: 80)
        let isActuated = false;
        if (comp.type === 'ondelay_changeover') {
          isActuated = components.some(
            (c) => c.tag === comp.tag && c.type === 'connection_timer' && Boolean(c.state.timerActive)
          ) || Boolean(comp.state.pressed);
        } else if (comp.type === 'offdelay_changeover') {
          isActuated = components.some(
            (c) => c.tag === comp.tag && c.type === 'disconnection_timer' && Boolean(c.state.timerActive)
          ) || Boolean(comp.state.pressed);
        } else if (comp.type === 'on_offdelay_changeover') {
          isActuated = components.some(
            (c) => c.tag === comp.tag && c.type === 'disconnect_connection_timer' && Boolean(c.state.timerActive)
          ) || Boolean(comp.state.pressed);
        } else {
          isActuated = isCoilActive || Boolean(comp.state.pressed);
        }
        comp.state.energized = isActuated;
        const comPt = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
        if (isActuated && comp.terminals.length >= 3) {
          // Conectado COM con NA
          const naPt = { x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY };
          union(key(comPt), key(naPt));
        } else if (!isActuated && comp.terminals.length >= 2) {
          // Conectado COM con NC
          const ncPt = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(comPt), key(ncPt));
        }
      } else if (
        comp.type === 'switch_no_nc' ||
        comp.type === 'pushbutton_no_nc' ||
        comp.type === 'pushbutton_emergency_no_nc' ||
        comp.type === 'limit_no_nc'
      ) {
        // Interruptor / pulsador / final de carrera doble: 11-12 (NC: 0, 1), 13-14 (NA: 2, 3)
        const isActuated = Boolean(comp.state.pressed || comp.state.closed);
        const naClosed = isActuated;
        const ncClosed = !isActuated;
        if (ncClosed && comp.terminals.length >= 2) {
          union(
            key({ x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY }),
            key({ x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY })
          );
        }
        if (naClosed && comp.terminals.length >= 4) {
          union(
            key({ x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY }),
            key({ x: comp.x + comp.terminals[3].relX, y: comp.y + comp.terminals[3].relY })
          );
        }
      } else if (
        comp.type === 'switch_changeover' ||
        comp.type === 'pushbutton_changeover' ||
        comp.type === 'pushbutton_emergency_changeover' ||
        comp.type === 'limit_changeover'
      ) {
        // Conmutador / inversor: 0 = 11 COM, 1 = 12 NC, 2 = 14 NA
        const isActuated = Boolean(comp.state.pressed || comp.state.closed);
        const comPt = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
        if (isActuated && comp.terminals.length >= 3) {
          // Conectado 11 con 14 (NA cerrado)
          const naPt = { x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY };
          union(key(comPt), key(naPt));
        } else if (!isActuated && comp.terminals.length >= 2) {
          // Conectado 11 con 12 (NC cerrado)
          const ncPt = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(comPt), key(ncPt));
        }
      } else if (comp.type === 'switch_I_0_II') {
        // Conmutador rotativo I-0-II: 0 = 11 COM (20, 0), 1 = 12 Pos I (0, 60), 2 = 14 Pos II (40, 60)
        const pos = comp.state.position ?? 0;
        const comPt = { x: comp.x + comp.terminals[0].relX, y: comp.y + comp.terminals[0].relY };
        if (pos === 1 && comp.terminals.length >= 2) {
          // Posición I: Conecta 11 con 12
          const p12 = { x: comp.x + comp.terminals[1].relX, y: comp.y + comp.terminals[1].relY };
          union(key(comPt), key(p12));
        } else if (pos === 2 && comp.terminals.length >= 3) {
          // Posición II: Conecta 11 con 14
          const p14 = { x: comp.x + comp.terminals[2].relX, y: comp.y + comp.terminals[2].relY };
          union(key(comPt), key(p14));
        }
      }
    }

    // Group keys by root
    const clusterMap = new Map<string, Point[]>();
    for (const k of parent.keys()) {
      const root = find(k);
      const [x, y] = k.split(',').map(Number);
      if (!clusterMap.has(root)) {
        clusterMap.set(root, []);
      }
      clusterMap.get(root)!.push({ x, y });
    }

    const clusters: ElectricalNode[] = [];
    for (const [id, points] of clusterMap.entries()) {
      clusters.push({
        id,
        points,
        potential: 'NONE',
      });
    }

    return clusters;
  }

  private static findClusterForPoint(clusters: ElectricalNode[], pt: Point): ElectricalNode | undefined {
    return clusters.find((c) => c.points.some((p) => Grid.pointsEqual(p, pt, 3)));
  }

  private static isDirectPhase(p?: PotentialType): boolean {
    return p === 'L1' || p === 'L2' || p === 'L3';
  }

  private static toCapPotential(p: PotentialType): PotentialType {
    if (p === 'L1') return 'CAP_L1';
    if (p === 'L2') return 'CAP_L2';
    if (p === 'L3') return 'CAP_L3';
    if (p === 'N') return 'CAP_N';
    return 'NONE';
  }

  private static hasOtherEnergizedCoilWithSameTag(
    components: CircuitComponent[],
    comp: CircuitComponent
  ): boolean {
    return components.some(
      (c) =>
        c !== comp &&
        c.tag === comp.tag &&
        (c.type === 'coil' ||
          c.type === 'connection_timer' ||
          c.type === 'disconnection_timer' ||
          c.type === 'disconnect_connection_timer' ||
          c.type === 'step_relay' ||
          c.type === 'bistable_coil') &&
        Boolean(c.state.energized)
    );
  }

  private static get3PhaseDirection(pU: PotentialType, pV: PotentialType, pW: PotentialType): 'CW' | 'CCW' {
    if (
      (pU === 'L1' && pV === 'L2' && pW === 'L3') ||
      (pU === 'L2' && pV === 'L3' && pW === 'L1') ||
      (pU === 'L3' && pV === 'L1' && pW === 'L2')
    ) {
      return 'CW';
    }
    return 'CCW';
  }

  private static evalSinglePhasePairDirection(pA: PotentialType, pB: PotentialType): 'CW' | 'CCW' | null {
    const aIsPhase = this.isDirectPhase(pA);
    const bIsPhase = this.isDirectPhase(pB);
    if (aIsPhase && pB === 'N') return 'CW';
    if (pA === 'N' && bIsPhase) return 'CCW';
    if (pA === 'DC_POS' && pB === 'DC_NEG') return 'CW';
    if (pA === 'DC_NEG' && pB === 'DC_POS') return 'CCW';
    if (aIsPhase && bIsPhase && pA !== pB) {
      if (
        (pA === 'L1' && pB === 'L2') ||
        (pA === 'L2' && pB === 'L3') ||
        (pA === 'L3' && pB === 'L1')
      ) {
        return 'CW';
      }
      return 'CCW';
    }
    if (aIsPhase && pB === `CAP_${pA}`) return 'CW';
    if (bIsPhase && pA === `CAP_${pB}`) return 'CCW';
    if (pA === 'N' && pB === 'CAP_N') return 'CW';
    if (pA === 'CAP_N' && pB === 'N') return 'CCW';
    return null;
  }

  private static eval3WireCapacitorGroup(
    pU: PotentialType,
    pC: PotentialType,
    pZ: PotentialType
  ): 'CW' | 'CCW' | null {
    // El común está fijado estrictamente en el borne central (C1 / C2)
    if (pC === 'N') {
      if (this.isDirectPhase(pU) && pZ === `CAP_${pU}`) return 'CW';
      if (this.isDirectPhase(pZ) && pU === `CAP_${pZ}`) return 'CCW';
    } else if (this.isDirectPhase(pC)) {
      if (pU === 'N' && pZ === 'CAP_N') return 'CW';
      if (pZ === 'N' && pU === 'CAP_N') return 'CCW';
      if (this.isDirectPhase(pU) && pU !== pC && pZ === `CAP_${pU}`) return 'CW';
      if (this.isDirectPhase(pZ) && pZ !== pC && pU === `CAP_${pZ}`) return 'CCW';
    }
    return null;
  }
}
