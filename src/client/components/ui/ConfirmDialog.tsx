import { ActionButton, type ActionButtonVariant } from './ActionButton';
import { BottomSheet } from './BottomSheet';

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  closeLabel: string;
  confirmVariant?: Extract<ActionButtonVariant, 'primary' | 'danger' | 'turquoise'>;
  loading?: boolean;
}

/**
 * Standardized confirmation dialog built on BottomSheet for sensitive actions
 * (linking, unlinking, disconnecting devices, or closing the Mini App).
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  closeLabel,
  confirmVariant = 'primary',
  loading = false,
}: ConfirmDialogProps) {
  return (
    <BottomSheet
      open={open}
      onClose={loading ? () => {} : onClose}
      title={title}
      description={description}
      closeLabel={closeLabel}
      footer={
        <div className="grid grid-cols-2 gap-3">
          <ActionButton
            variant="secondary"
            fullWidth
            disabled={loading}
            onClick={onClose}
          >
            {cancelLabel}
          </ActionButton>
          <ActionButton
            variant={confirmVariant}
            fullWidth
            loading={loading}
            onClick={onConfirm}
          >
            {confirmLabel}
          </ActionButton>
        </div>
      }
    />
  );
}
