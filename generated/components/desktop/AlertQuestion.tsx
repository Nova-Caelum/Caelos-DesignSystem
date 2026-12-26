// Written by the engine from recipes/overlays.shared.alert-question.yaml. Do not edit it: change the card.
'use client';

import { useId, type ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/overlays.shared.alert-question';
import { ButtonPart, type ButtonProps } from './Button';
import { ButtonAnswerPart, type ButtonAnswerProps } from './ButtonAnswer';
import { IconPart, type IconProps } from './Icon';
import { InputPart, type InputProps } from './Input';
import './AlertQuestion.css';

// One plain word fills the one thing that ButtonAnswer must have.
type ButtonAnswerOrWord = ButtonAnswerProps | Extract<ButtonAnswerProps['label'], string>;
const asButtonAnswer = (given: ButtonAnswerOrWord): ButtonAnswerProps => (typeof given === 'string' ? { label: given } : given);

type Own = {
  question: { title: string; answer: ButtonAnswerOrWord[] }[];
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type AlertQuestionProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/overlays.shared.alert-question.ts gives back: attributes and handlers for each part. */
export type AlertQuestionBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'div'>;
    question?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    header?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    icon?: (questionIndex: number) => Partial<IconProps>;
    title?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    pagination?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    tag?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    previous?: (questionIndex: number) => Partial<ButtonProps>;
    next?: (questionIndex: number) => Partial<ButtonProps>;
    body?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    answers?: (questionIndex: number) => ComponentPropsWithRef<'div'>;
    answer?: (questionIndex: number, answerIndex: number) => Partial<ButtonAnswerProps>;
    other?: (questionIndex: number) => Partial<ButtonAnswerProps>;
    input?: (questionIndex: number) => Partial<InputProps>;
  };
};

/** The card that pops up above the message box when an agent needs you to pick an answer. The question is at the top. Below is a list of answers, and the last one is always Other. With several questions, it shows one at a time. It is dark see-through glass, without the amber light of the Permission card. */
export function AlertQuestion(props: AlertQuestionProps) {
  return <AlertQuestionPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function AlertQuestionPart(props: AlertQuestionProps & { held?: string }) {
  const { question, behavior, held, ...rest } = props;
  const id = useId();
  const { parts }: AlertQuestionBehavior = useBehavior(props);
  const shownQuestion = Math.max(0, question.findIndex((_, at) => !parts.question?.(at)?.hidden));
  return (
    <div className={held ? `caelos-desktop-alert-question--space ${held}` : 'caelos-desktop-alert-question--space'}>
      <div
        role="group"
        aria-labelledby={`${id}-title-${shownQuestion}`}
        {...rest}
        {...parts.root}
        className="caelos-desktop-alert-question"
      >
        {question.map((questionItem, questionIndex, questionList) => (
          <div
            key={questionIndex}
            {...parts.question?.(questionIndex)}
            className="caelos-desktop-alert-question__question"
          >
            <div {...parts.header?.(questionIndex)} className="caelos-desktop-alert-question__header">
              <IconPart
                glyph="MessageCircleQuestion"
                {...parts.icon?.(questionIndex)}
                held="caelos-desktop-alert-question__icon"
              />
              <div
                id={`${id}-title-${questionIndex}`}
                {...parts.title?.(questionIndex)}
                className="caelos-desktop-alert-question__title"
              >
                {questionItem.title}
              </div>
              <div {...parts.pagination?.(questionIndex)} className="caelos-desktop-alert-question__pagination">
                <div {...parts.tag?.(questionIndex)} className="caelos-desktop-alert-question__tag">
                  {`Question ${questionIndex + 1} of ${questionList.length}`}
                </div>
                <ButtonPart
                  label="Previous question"
                  icon="ChevronLeft"
                  variant="text"
                  size="md"
                  isLabelHidden
                  disabled={questionIndex === 0 || undefined}
                  {...parts.previous?.(questionIndex)}
                  held="caelos-desktop-alert-question__previous"
                />
                <ButtonPart
                  label="Next question"
                  icon="ChevronRight"
                  variant="text"
                  size="md"
                  isLabelHidden
                  disabled={questionIndex === questionList.length - 1 || undefined}
                  {...parts.next?.(questionIndex)}
                  held="caelos-desktop-alert-question__next"
                />
              </div>
            </div>
            <div {...parts.body?.(questionIndex)} className="caelos-desktop-alert-question__body">
              <div
                role="group"
                aria-label="Suggested answers"
                {...parts.answers?.(questionIndex)}
                className="caelos-desktop-alert-question__answers"
              >
                {questionItem.answer.map((answerItem, answerIndex) => (
                  <ButtonAnswerPart
                    key={answerIndex}
                    {...asButtonAnswer(answerItem)}
                    {...parts.answer?.(questionIndex, answerIndex)}
                    held="caelos-desktop-alert-question__answer"
                  />
                ))}
                <ButtonAnswerPart
                  label="Other"
                  aria-controls={`${id}-input-${questionIndex}`}
                  {...parts.other?.(questionIndex)}
                  held="caelos-desktop-alert-question__other"
                />
                <InputPart
                  id={`${id}-input-${questionIndex}`}
                  label="Other answer"
                  placeholder="Other answer"
                  isLabelHidden
                  {...parts.input?.(questionIndex)}
                  held="caelos-desktop-alert-question__input"
                />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
