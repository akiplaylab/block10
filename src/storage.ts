import type { ComplementRound, Operation } from './complement';
import { mainTotal, selectableTotals } from './totals';

const preview = /\/test\/(pr-\d+)\/$/.exec(import.meta.env.BASE_URL)?.[1];
const storagePrefix = import.meta.env.MODE === 'pages-test'
  ? ['block10.test', preview].filter(Boolean).join('.')
  : 'block10';
const soundKey = `${storagePrefix}.sound`;
const answerMethodKey = `${storagePrefix}.answerMethod`;
const lastSelectedTotalKey = `${storagePrefix}.lastSelectedTotal`;
const operationKey = `${storagePrefix}.operation`;

export const defaultOperation: Operation = 'addition';

export function readOperation(): Operation {
  try {
    return localStorage.getItem(operationKey) === 'subtraction' ? 'subtraction' : defaultOperation;
  } catch {
    return defaultOperation;
  }
}

export function saveOperation(operation: Operation) {
  try {
    localStorage.setItem(operationKey, operation);
  } catch {
    return;
  }
}

export type AnswerMethod = 'blocks' | 'choices' | 'input';

export const defaultAnswerMethod: AnswerMethod = 'blocks';
export const defaultSound = true;

export function isAnswerMethod(value: unknown): value is AnswerMethod {
  return value === 'blocks' || value === 'choices' || value === 'input';
}

export function readAnswerMethod(): AnswerMethod {
  try {
    const value = localStorage.getItem(answerMethodKey);
    return isAnswerMethod(value) ? value : defaultAnswerMethod;
  } catch {
    return defaultAnswerMethod;
  }
}

export function saveAnswerMethod(method: AnswerMethod) {
  try {
    localStorage.setItem(answerMethodKey, method);
  } catch {
    return;
  }
}

export function readLastSelectedTotal() {
  try {
    const total = Number(localStorage.getItem(lastSelectedTotalKey));
    return selectableTotals.includes(total) ? total : mainTotal;
  } catch {
    return mainTotal;
  }
}

export function saveLastSelectedTotal(total: number) {
  try {
    localStorage.setItem(lastSelectedTotalKey, String(total));
  } catch {
    return;
  }
}

export function readSound() {
  try {
    const value = localStorage.getItem(soundKey);
    return value === null ? defaultSound : value !== 'off';
  } catch {
    return defaultSound;
  }
}

export function saveSound(enabled: boolean) {
  try {
    localStorage.setItem(soundKey, enabled ? 'on' : 'off');
  } catch {
    return;
  }
}

export function saveComplementCompletion(round: ComplementRound, operation: Operation) {
  const mode = round.total === mainTotal ? 'makeTen' : 'make' + round.total;
  const key = operation === 'subtraction'
    ? `${storagePrefix}.subtraction.${mode}.history`
    : `${storagePrefix}.${mode}.history`;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    const history = Array.isArray(saved) ? saved : [];
    history.push({
      operation,
      first: round.known,
      choices: round.choices,
      attempts: round.attempts,
      attemptCount: round.attempts.length,
      elapsedMs: Math.round(performance.now() - round.startedAt),
      completedAt: new Date().toISOString(),
    });
    localStorage.setItem(key, JSON.stringify(history));
  } catch {
    return;
  }
}
