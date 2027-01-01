import { CanDeactivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { ConfirmationService } from '../services/confirmation.service';

export interface HasUnsavedChanges {
  isFormDirty(): boolean;
}

export const canDeactivateUnsavedChanges: CanDeactivateFn<HasUnsavedChanges> = (component) => {
  // Set when the item was just given up, so its edits can't be saved
  if (inject(Router).getCurrentNavigation()?.extras.state?.['discardChanges']) return true;

  if (component.isFormDirty()) {
    const confirmationService = inject(ConfirmationService);
    return confirmationService.confirm({
      title: 'Unsaved Changes',
      message: 'You have unsaved changes. Are you sure you want to leave?',
      confirmText: 'Leave',
      cancelText: 'Stay',
      type: 'warning',
      primaryAction: 'cancel'
    });
  }
  return true;
};
