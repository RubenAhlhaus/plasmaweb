import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { isValidProgramName } from '@/hooks/useNestSend';

export type NestSendDialogsProps = {
  /** The name being typed for the program, or null when the dialog is closed. */
  nameDraft: string | null;
  onNameChange: (name: string | null) => void;
  onConfirmName: () => void;
  /** The program whose `.ngc` already exists, or null when there is nothing to confirm. */
  overwriteName: string | null;
  onConfirmOverwrite: () => void;
  onCancelOverwrite: () => void;
};

/** Send to program's prompts: a program name when the layout has none, and replacing an existing file. */
export function NestSendDialogs({
  nameDraft,
  onNameChange,
  onConfirmName,
  overwriteName,
  onConfirmOverwrite,
  onCancelOverwrite,
}: NestSendDialogsProps) {
  const { t } = useTranslation('plasma');
  const draft = (nameDraft ?? '').trim();
  const nameOk = isValidProgramName(draft);

  return (
    <>
      <Dialog open={nameDraft !== null} onOpenChange={(open) => !open && onNameChange(null)}>
        <DialogContent title={t('nest.sendNameTitle')} data-e2e="nest-send-name-dialog">
          <label className="flex flex-col gap-1 text-sm text-muted-foreground">
            {t('nest.programName')}
            <input
              className="rounded-md border border-input bg-background/80 px-3 py-2 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              value={nameDraft ?? ''}
              maxLength={64}
              data-e2e="nest-send-name"
              onChange={(e) => onNameChange(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && nameOk && onConfirmName()}
            />
          </label>
          <p className={`text-xs ${draft && !nameOk ? 'text-destructive' : 'text-muted-foreground'}`}>
            {t('nest.nameRule')}
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => onNameChange(null)}>
              {t('nest.cancel')}
            </Button>
            <Button data-e2e="nest-send-name-confirm" disabled={!nameOk} onClick={onConfirmName}>
              {t('nest.send')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={overwriteName !== null} onOpenChange={(open) => !open && onCancelOverwrite()}>
        <DialogContent title={t('nest.sendOverwriteTitle')} data-e2e="nest-send-overwrite-dialog">
          <p className="text-sm">{t('nest.sendOverwrite', { name: overwriteName ?? '' })}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={onCancelOverwrite}>
              {t('nest.cancel')}
            </Button>
            <Button variant="destructive" data-e2e="nest-send-overwrite-confirm" onClick={onConfirmOverwrite}>
              {t('nest.sendOverwriteConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
