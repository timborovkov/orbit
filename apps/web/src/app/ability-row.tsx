'use client';

import { type ReactNode, useOptimistic, useState } from 'react';

import { ChevronRight } from 'lucide-react';

import { AbilityPanel } from '@/app/ability-panel';
import { Price } from '@/app/price';
import { useHydrated } from '@/app/use-hydrated';
import { type SaveAction, useSave } from '@/app/use-save';
import { Segment, type SegmentOption } from '@/components/segment';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Switch } from '@/components/ui/switch';
import type { FormValues } from '@/lib/form-values';
import type { ToolPrice } from '@/lib/tool-prices';

export interface AbilityOption extends SegmentOption<string> {
  label: string;
  /** Said before it is chosen, for a choice that lets the agent act alone. */
  confirm?: string;
  /** What this choice sends besides its value. */
  values?: FormValues;
}

/** How much the agent may do. Two options named on and off make a switch. */
export interface AbilityChoice {
  value: string;
  options: AbilityOption[];
  /** The field the chosen value travels in. */
  name: string;
  /** Everything else the action needs. */
  values: FormValues;
  action: SaveAction;
}

function ChoiceControl({
  title,
  choice: { options, name, values, action },
  shown,
  pending,
  choose,
}: {
  title: string;
  choice: AbilityChoice;
  shown: string;
  pending: boolean;
  choose: (option: AbilityOption, action: SaveAction, values: FormValues) => void;
}) {
  const hydrated = useHydrated();
  const [confirming, setConfirming] = useState<AbilityOption>();
  const disabled = pending || !hydrated;
  const send = (option: AbilityOption) => {
    choose(option, action, [
      ...values.filter(([field]) => field !== name),
      ...(option.values ?? []),
      [name, option.value],
    ]);
  };
  const pick = (value: string) => {
    const option = options.find((candidate) => candidate.value === value);
    if (option?.confirm) setConfirming(option);
    else if (option) send(option);
  };
  return (
    <>
      {options.some(({ value }) => value === 'true') ? (
        <Switch
          aria-label={title}
          checked={shown === 'true'}
          disabled={disabled}
          onCheckedChange={(on) => {
            pick(String(on));
          }}
        />
      ) : (
        <Segment
          label={title}
          value={shown}
          options={options}
          disabled={disabled}
          onChange={pick}
        />
      )}
      <AlertDialog
        open={Boolean(confirming)}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title} without asking you?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.confirm} You can change this back at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirming) send(confirming);
              }}
            >
              Let it work by itself
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** One thing the agent can do: how much of it, and behind the row how it does it. */
export function AbilityRow({
  id,
  title,
  description,
  line,
  problem = false,
  choice,
  price,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  /** At most one line about its state. */
  line?: ReactNode;
  /** The line says what stands in the way. */
  problem?: boolean;
  choice?: AbilityChoice;
  /** What one use costs. Without one nothing is claimed. */
  price?: ToolPrice;
  /** Its panel. Without one the row only carries its control. */
  children?: ReactNode;
}) {
  const hydrated = useHydrated();
  const { pending, answer, save } = useSave();
  const [shown, showChoice] = useOptimistic(choice?.value ?? '');
  const text = (
    <span className="ability-text">
      <span className="ability-heading">
        <span className="ability-title">{title}</span>
        <Price of={price} />
      </span>
      {line && (
        <span className="ability-line" data-problem={problem || undefined}>
          {line}
        </span>
      )}
    </span>
  );
  return (
    <div className="ability-row" data-ability={title}>
      {children ? (
        <AbilityPanel
          id={id}
          title={title}
          description={description}
          trigger={
            <button type="button" className="ability-open" disabled={!hydrated}>
              {text}
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          }
        >
          {children}
          {price && (
            <p className="ability-cost">
              {price.label}. {price.detail}
            </p>
          )}
        </AbilityPanel>
      ) : (
        <div className="ability-open">{text}</div>
      )}
      {choice && (
        <div className="ability-control">
          <ChoiceControl
            title={title}
            choice={choice}
            shown={shown}
            pending={pending}
            choose={(option, action, values) => {
              save(action, values, () => {
                showChoice(option.value);
              });
            }}
          />
        </div>
      )}
      {answer && (
        <p
          className="ability-answer"
          role={answer.refused ? 'alert' : 'status'}
          data-refused={answer.refused || undefined}
        >
          {answer.text}
        </p>
      )}
    </div>
  );
}
