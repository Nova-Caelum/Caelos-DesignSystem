import { useLayoutEffect, useRef, useState } from 'react';
import type { AlertQuestionBehavior, AlertQuestionProps } from '../../generated/components/desktop/AlertQuestion';
import { moveKeyboard, useReply, type MessageBox } from './message-box';

export type BehaviorProps = {
  /** The words of every answer, in the order of the questions. They come once, when each question has one. */
  onAnswers: (answers: string[]) => void;
  messageBox: MessageBox;
};

// `place` is where the answer is in its list. Words of your own have none, so no answer on the list is picked.
type Answer = { words: string; place?: number };
type Arrow = 'previous' | 'next';

export function useBehavior({ question: questions, behavior: { onAnswers, messageBox } }: AlertQuestionProps): AlertQuestionBehavior {
  const [closed, setClosed] = useState(false);
  const [answers, setAnswers] = useState<(Answer | undefined)[]>([]);
  // The question that shows, and the button that the keyboard goes to when it comes.
  const [shown, setShown] = useState<{ at: number; keyboard?: 'answer' | Arrow }>({ at: 0 });
  // For each question, what was in the message box when a person left Other.
  const kept = useRef<string[]>([]);
  const buttons = { answer: useRef<HTMLButtonElement>(null), previous: useRef<HTMLButtonElement>(null), next: useRef<HTMLButtonElement>(null) };

  const give = (answer: Answer, keyboard?: 'answer') => {
    const all = questions.map((_, at) => (at === shown.at ? answer : answers[at]));
    const missing = all.findIndex((one) => !one);
    kept.current[shown.at] = '';
    setAnswers(all);
    if (missing >= 0) return setShown({ at: missing, keyboard });
    setClosed(true);
    onAnswers(all.map((one) => one!.words));
    moveKeyboard(messageBox);
  };
  const reply = useReply(messageBox, 'other answer:', (words) => give({ words }));
  const pick = (place: number) => {
    const answer = questions[shown.at].answer[place];
    reply.leave();
    give({ words: typeof answer === 'string' ? answer : answer.label, place }, 'answer');
  };
  const turn = (arrow: Arrow) => {
    if (reply.writing) kept.current[shown.at] = messageBox.read();
    reply.leave();
    setShown({ at: shown.at + (arrow === 'next' ? 1 : -1), keyboard: arrow });
  };

  // Each question has its own arrows and answers, so the keyboard moves once the new question is there.
  useLayoutEffect(() => {
    if (!shown.keyboard) return;
    const button = buttons[shown.keyboard].current;
    if (shown.keyboard !== 'answer' && !button?.disabled) button?.focus();
    else if (buttons.answer.current) moveKeyboard(buttons.answer.current);
  }, [shown]);

  const here = (at: number, button: keyof typeof buttons) => (at === shown.at ? buttons[button] : undefined);
  return {
    parts: {
      root: { hidden: closed },
      question: (at) => ({ hidden: at !== shown.at }),
      previous: (at) => ({ ref: here(at, 'previous'), onClick: () => turn('previous') }),
      next: (at) => ({ ref: here(at, 'next'), onClick: () => turn('next') }),
      answer: (at, place) => ({
        ref: place === 0 ? here(at, 'answer') : undefined,
        selected: answers[at]?.place === place,
        onClick: () => pick(place),
      }),
      other: (at) => ({ 'aria-pressed': reply.writing && at === shown.at, onClick: () => reply.begin(kept.current[at]) }),
    },
  };
}
