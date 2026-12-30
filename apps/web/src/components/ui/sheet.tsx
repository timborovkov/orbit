'use client';

import * as React from 'react';

import { XIcon } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { cn } from '@/lib/utils';

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

/**
 * A panel along the edge of the window with its title on top, full screen on phones. Give the
 * content a `sheet-body`, which scrolls, and optionally a `sheet-footer`, which stays in view.
 */
export function SheetContent({
  title,
  description,
  side = 'right',
  size = 'default',
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Content>, 'title'> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  side?: 'left' | 'right';
  /** Wide suits writing and lists. */
  size?: 'default' | 'wide';
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="sheet-overlay" />
      <DialogPrimitive.Content
        className={cn('sheet', className)}
        data-side={side}
        data-size={size}
        {...(description ? {} : { 'aria-describedby': undefined })}
        {...props}
      >
        <header className="sheet-header">
          <div>
            <DialogPrimitive.Title className="sheet-title">{title}</DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="sheet-description">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close className="sheet-close" aria-label="Close">
            <XIcon size={18} aria-hidden="true" />
          </DialogPrimitive.Close>
        </header>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
