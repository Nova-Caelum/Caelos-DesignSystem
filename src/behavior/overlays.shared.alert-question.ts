import { useLayoutEffect, useRef, useState } from 'react';
import type { AlertQuestionBehavior, AlertQuestionProps } from '../../generated/components/desktop/AlertQuestion';
import { moveKeyboard, useField, type MessageBox } from './message-box';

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
  const buttons = { answer: useRef<HTMLButtonElement>(null), previous: useRef<HTMLButtonElement>(null), next: useRef<HTMLButtonElement>(null) };

  const give = (answer: Answer) => {
    const all = questions.map((_, at) => (at === shown.at ? answer : answers[at]));
    const missing = all.findIndex((one) => !one);
    setAnswers(all);
    if (missing >= 0) return setShown({ at: missing, keyboard: 'answer' });
    setClosed(true);
    onAnswers(all.map((one) => one!.words));
    moveKeyboard(messageBox);
  };
  // Each question has a field of its own, so its words are still there when a person comes back.
  const field = useField((words) => give({ words }));
  const pick = (place: number) => {
    const answer = questions[shown.at].answer[place];
    field.clear();
    give({ words: typeof answer === 'string' ? answer : answer.label, place });
  };
  const turn = (arrow: Arrow) => {
    field.close();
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
      // It turns into the field. It is not one of the answers that you pick, so it has no pressed state.
      other: () => ({ hidden: field.open, 'aria-pressed': undefined, onClick: field.begin }),
      input: (at) => (at === shown.at ? field.input : { hidden: true }),
    },
  };
}
