import { Component, OnInit, OnDestroy, Input, Output, EventEmitter } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { Product, ProductImage } from '../../../models/product.model';
import { LocationService } from '../../../services/location.service';
import { ProductService } from '../../../services/product.service';
import { AuthService } from '../../../services/auth.service';
import { NotificationService } from '../../../services/notification.service';
import { ConfirmationService } from '../../../services/confirmation.service';
import { IconComponent } from '../../../components/shared/icon/icon.component';
import { FileUploadComponent } from '../../../components/shared/file-upload/file-upload.component';
import { ProductAttribute, ProductAttributeValue, ProductVariant } from '../../../models/location.model';

@Component({
  selector: 'app-product-variants-tab',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, FileUploadComponent],
  templateUrl: './product-variants-tab.component.html',
})
export class ProductVariantsTabComponent implements OnInit, OnDestroy {
  @Input() initialProduct: Product | null = null;
  @Input() productImages: ProductImage[] = [];
  @Input() locked = false;
  @Output() imagesChanged = new EventEmitter<ProductImage[]>();

  productId: number | null = null;
  hasVariants = false;
  loadingProduct = true;
  loadingAttributes = true;
  loadingVariants = true;
  saving = false;
  isAdmin = false;

  attributes: ProductAttribute[] = [];
  variants: ProductVariant[] = [];

  // Attribute management
  newAttributeName = '';
  addingAttribute = false;
  editingAttributeId: number | null = null;
  editAttributeName = '';

  // Value management
  expandedAttributeId: number | null = null;
  newValueMap: Record<number, string> = {};

  // Variant form
  showVariantForm = false;
  variantForm: {
    sku: string;
    price_override: string;
    status: 'active' | 'inactive';
    selections: Record<number, number>; // attribute_id -> attribute_value_id
    image_id: number | null;
  } = { sku: '', price_override: '', status: 'active', selections: {}, image_id: null };

  editingVariantId: number | null = null;
  editVariantForm: {
    sku: string;
    price_override: string;
    status: 'active' | 'inactive';
    selections: Record<number, number>;
    image_id: number | null;
  } = { sku: '', price_override: '', status: 'active', selections: {}, image_id: null };

  // Image picker state: 'new' | variantId | null
  showImagePickerFor: 'new' | number | null = null;
  uploadingForContext: 'new' | number | null = null;
  variantUploadFiles: File[] | null = null;

  private routeSub: Subscription | null = null;

  constructor(
    private route: ActivatedRoute,
    private locationService: LocationService,
    private productService: ProductService,
    private authService: AuthService,
    private notificationService: NotificationService,
    private confirmationService: ConfirmationService,
  ) {}

  ngOnInit(): void {
    this.isAdmin = this.authService.isAdmin();
    this.routeSub = this.route.params.subscribe(params => {
      if (params['id']) {
        this.productId = parseInt(params['id'] as string, 10);
        if (this.initialProduct) {
          this.hasVariants = this.initialProduct.has_variants ?? false;
          this.loadingProduct = false;
          if (this.hasVariants) this.loadVariants();
          else this.loadingVariants = false;
        } else {
          this.loadProduct();
        }
        this.loadAttributes();
      }
    });
  }

  ngOnDestroy(): void {
    this.routeSub?.unsubscribe();
  }

  loadProduct(): void {
    if (!this.productId) return;
    this.loadingProduct = true;
    this.productService.getProduct(this.productId).subscribe({
      next: (product) => {
        this.hasVariants = product.has_variants ?? false;
        this.loadingProduct = false;
        if (this.hasVariants) this.loadVariants();
        else this.loadingVariants = false;
      },
      error: () => { this.loadingProduct = false; this.loadingVariants = false; },
    });
  }

  loadAttributes(): void {
    if (!this.productId) return;
    this.loadingAttributes = true;
    this.locationService.getProductAttributes(this.productId).subscribe({
      next: (attrs) => { this.attributes = attrs; this.loadingAttributes = false; },
      error: () => { this.loadingAttributes = false; },
    });
  }

  loadVariants(): void {
    if (!this.productId) return;
    this.loadingVariants = true;
    this.locationService.getProductVariants(this.productId).subscribe({
      next: (variants) => { this.variants = variants; this.loadingVariants = false; },
      error: () => { this.loadingVariants = false; },
    });
  }

  enableVariants(): void {
    if (!this.productId || this.saving) return;
    this.saving = true;
    this.productService.updateProduct(this.productId, { has_variants: true }).subscribe({
      next: () => {
        this.hasVariants = true;
        this.saving = false;
        this.loadVariants();
        this.notificationService.showSuccess('Variants enabled.');
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to enable variants.');
      },
    });
  }

  toggleVariants(): void {
    if (this.hasVariants) {
      this.disableVariants();
    } else {
      this.enableVariants();
    }
  }

  disableVariants(): void {
    if (!this.productId || this.saving) return;
    if (this.variants.length > 0) {
      this.notificationService.showError('Delete all variants before disabling variants.');
      return;
    }
    this.saving = true;
    this.productService.updateProduct(this.productId, { has_variants: false }).subscribe({
      next: () => {
        this.hasVariants = false;
        this.saving = false;
        this.variants = [];
        this.notificationService.showSuccess('Variants disabled.');
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to disable variants.');
      },
    });
  }

  // --- Attribute management ---

  addAttribute(): void {
    if (!this.productId || !this.newAttributeName.trim() || this.saving) return;
    this.saving = true;
    this.locationService.createProductAttribute(this.productId, { name: this.newAttributeName.trim() }).subscribe({
      next: (attr) => {
        this.attributes.push(attr);
        this.newAttributeName = '';
        this.addingAttribute = false;
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to create attribute.');
      },
    });
  }

  startEditAttribute(attr: ProductAttribute): void {
    this.editingAttributeId = attr.id;
    this.editAttributeName = attr.name;
  }

  saveEditAttribute(attr: ProductAttribute): void {
    if (!this.editAttributeName.trim() || this.saving) return;
    this.saving = true;
    this.locationService.updateProductAttribute(attr.id, { name: this.editAttributeName.trim() }).subscribe({
      next: (updated) => {
        const idx = this.attributes.findIndex(a => a.id === attr.id);
        if (idx >= 0) this.attributes[idx] = { ...this.attributes[idx], ...updated };
        this.editingAttributeId = null;
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to update attribute.');
      },
    });
  }

  async deleteAttribute(attr: ProductAttribute): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Attribute',
      message: `Delete attribute "${attr.name}"?`,
      warning: 'This cannot be undone.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });
    if (!confirmed) return;
    this.locationService.deleteProductAttribute(attr.id).subscribe({
      next: () => { this.attributes = this.attributes.filter(a => a.id !== attr.id); },
      error: (err) => { this.notificationService.showError(err?.error?.error || 'Failed to delete attribute.'); },
    });
  }

  toggleAttributeExpand(attrId: number): void {
    this.expandedAttributeId = this.expandedAttributeId === attrId ? null : attrId;
  }

  // --- Value management ---

  addValue(attr: ProductAttribute): void {
    const val = (this.newValueMap[attr.id] || '').trim();
    if (!val || this.saving) return;
    this.saving = true;
    this.locationService.createAttributeValue(attr.id, { value: val }).subscribe({
      next: (created) => {
        const idx = this.attributes.findIndex(a => a.id === attr.id);
        if (idx >= 0) {
          if (!this.attributes[idx].values) this.attributes[idx].values = [];
          this.attributes[idx].values!.push(created);
        }
        this.newValueMap[attr.id] = '';
        this.saving = false;
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to add value.');
      },
    });
  }

  focusValueInput(attrId: number): void {
    const el = document.getElementById(`value-input-${attrId}`);
    el?.focus();
  }

  async deleteValue(attr: ProductAttribute, value: ProductAttributeValue): Promise<void> {
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Value',
      message: `Delete value "${value.value}"?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });
    if (!confirmed) return;
    this.locationService.deleteAttributeValue(attr.id, value.id).subscribe({
      next: () => {
        const idx = this.attributes.findIndex(a => a.id === attr.id);
        if (idx >= 0 && this.attributes[idx].values) {
          this.attributes[idx].values = this.attributes[idx].values!.filter(v => v.id !== value.id);
        }
      },
      error: (err) => { this.notificationService.showError(err?.error?.error || 'Failed to delete value.'); },
    });
  }

  // --- Variant form ---

  openVariantForm(): void {
    this.showVariantForm = true;
    this.variantForm = { sku: '', price_override: '', status: 'active', selections: {}, image_id: null };
  }

  closeVariantForm(): void {
    this.showVariantForm = false;
    this.showImagePickerFor = null;
  }

  createVariant(): void {
    if (!this.productId || this.saving) return;
    const attributeValueIds = Object.values(this.variantForm.selections);
    if (attributeValueIds.length === 0) {
      this.notificationService.showError('Select at least one attribute value.');
      return;
    }
    this.saving = true;
    const priceOverride = this.variantForm.price_override !== '' ? parseFloat(this.variantForm.price_override) : null;
    this.locationService.createProductVariant(this.productId, {
      sku: this.variantForm.sku.trim() || undefined,
      price_override: priceOverride,
      status: this.variantForm.status,
      attribute_value_ids: attributeValueIds,
      image_id: this.variantForm.image_id,
    }).subscribe({
      next: (variant) => {
        this.variants.push(variant);
        this.showVariantForm = false;
        this.showImagePickerFor = null;
        this.saving = false;
        this.notificationService.showSuccess('Variant created.');
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to create variant.');
      },
    });
  }

  startEditVariant(variant: ProductVariant): void {
    this.editingVariantId = variant.id;
    const selections: Record<number, number> = {};
    (variant.attributeValues || []).forEach(av => {
      if (av.attribute?.id) selections[av.attribute.id] = av.id;
    });
    this.editVariantForm = {
      sku: variant.sku ?? '',
      price_override: variant.price_override != null ? String(variant.price_override) : '',
      status: variant.status,
      selections,
      image_id: variant.image_id ?? null,
    };
    this.showImagePickerFor = null;
  }

  saveEditVariant(variant: ProductVariant): void {
    if (!this.productId || this.saving) return;
    const attributeValueIds = Object.values(this.editVariantForm.selections);
    if (attributeValueIds.length === 0) {
      this.notificationService.showError('Select at least one attribute value.');
      return;
    }
    this.saving = true;
    const priceOverride = this.editVariantForm.price_override !== '' ? parseFloat(this.editVariantForm.price_override) : null;
    this.locationService.updateProductVariant(this.productId, variant.id, {
      sku: this.editVariantForm.sku.trim() || undefined,
      price_override: priceOverride,
      status: this.editVariantForm.status,
      attribute_value_ids: attributeValueIds,
      image_id: this.editVariantForm.image_id,
    }).subscribe({
      next: (updated) => {
        const idx = this.variants.findIndex(v => v.id === variant.id);
        if (idx >= 0) this.variants[idx] = updated;
        this.editingVariantId = null;
        this.showImagePickerFor = null;
        this.saving = false;
        this.notificationService.showSuccess('Variant saved.');
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Failed to update variant.');
      },
    });
  }

  async deleteVariant(variant: ProductVariant): Promise<void> {
    if (!this.productId) return;
    const confirmed = await this.confirmationService.confirm({
      title: 'Delete Variant',
      message: 'Delete this variant?',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      type: 'danger',
    });
    if (!confirmed) return;
    this.locationService.deleteProductVariant(this.productId, variant.id).subscribe({
      next: () => {
        this.variants = this.variants.filter(v => v.id !== variant.id);
        this.notificationService.showSuccess('Variant deleted.');
      },
      error: (err) => { this.notificationService.showError(err?.error?.error || 'Failed to delete variant.'); },
    });
  }

  // --- Image picker ---

  openImagePicker(context: 'new' | number): void {
    this.showImagePickerFor = context;
    this.variantUploadFiles = null;
  }

  closeImagePicker(): void {
    this.showImagePickerFor = null;
    this.variantUploadFiles = null;
  }

  selectImageForVariant(image: ProductImage): void {
    if (this.showImagePickerFor === 'new') {
      this.variantForm.image_id = image.id;
    } else if (typeof this.showImagePickerFor === 'number') {
      this.editVariantForm.image_id = image.id;
    }
    this.showImagePickerFor = null;
  }

  clearVariantImage(context: 'new' | 'edit'): void {
    if (context === 'new') {
      this.variantForm.image_id = null;
    } else {
      this.editVariantForm.image_id = null;
    }
  }

  getImageById(imageId: number | null | undefined): ProductImage | undefined {
    if (!imageId) return undefined;
    return this.productImages.find(i => i.id === imageId);
  }

  onVariantUploadFilesSelected(files: File[]): void {
    if (files.length > 0) this.variantUploadFiles = files;
  }

  uploadVariantImage(): void {
    if (!this.productId || !this.variantUploadFiles || this.variantUploadFiles.length === 0) return;
    const file = this.variantUploadFiles[0];
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      this.notificationService.showError('Invalid file type.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      this.notificationService.showError('File too large (max 10 MB).');
      return;
    }

    const context = this.showImagePickerFor;
    this.uploadingForContext = context;
    this.productService.uploadImage(this.productId, file).subscribe({
      next: (img) => {
        const updatedImages = [...this.productImages, img];
        this.imagesChanged.emit(updatedImages);
        this.uploadingForContext = null;
        this.variantUploadFiles = null;
        this.showImagePickerFor = null;

        if (context === 'new') {
          this.variantForm.image_id = img.id;
          this.notificationService.showSuccess('Image uploaded and assigned.');
        } else if (typeof context === 'number') {
          // Auto-save the variant so the image assignment persists immediately
          const variant = this.variants.find(v => v.id === context);
          if (variant) {
            this.editVariantForm.image_id = img.id;
            this.saveEditVariantImage(variant);
          }
        }
      },
      error: (err) => {
        this.uploadingForContext = null;
        this.notificationService.showError(err?.error?.error || 'Failed to upload image.');
      },
    });
  }

  /** Save only the image_id change for an existing variant (called after image upload). */
  private saveEditVariantImage(variant: ProductVariant): void {
    if (!this.productId || this.saving) return;
    this.saving = true;
    this.locationService.updateProductVariant(this.productId, variant.id, {
      image_id: this.editVariantForm.image_id,
    }).subscribe({
      next: (updated) => {
        const idx = this.variants.findIndex(v => v.id === variant.id);
        if (idx >= 0) this.variants[idx] = updated;
        this.saving = false;
        this.notificationService.showSuccess('Image uploaded and saved to variant.');
      },
      error: (err) => {
        this.saving = false;
        this.notificationService.showError(err?.error?.error || 'Image uploaded but failed to assign to variant. Click Save to retry.');
      },
    });
  }

  // --- Generate all combinations ---

  get canGenerateCombinations(): boolean {
    return this.attributes.some(a => (a.values?.length ?? 0) > 0);
  }

  generateAllCombinations(): void {
    if (!this.productId || this.saving) return;

    // Build cartesian product of all attribute values
    const attributesWithValues = this.attributes.filter(a => (a.values?.length ?? 0) > 0);
    if (attributesWithValues.length === 0) {
      this.notificationService.showError('Add attribute values before generating combinations.');
      return;
    }

    const valueSets: ProductAttributeValue[][] = attributesWithValues.map(a => a.values!);
    const combinations = this.cartesianProduct(valueSets);

    // Build set of existing variant fingerprints (sorted attribute_value_id list as string)
    const existingFingerprints = new Set(
      this.variants.map(v =>
        (v.attributeValues ?? []).map(av => av.id).sort((a, b) => a - b).join(',')
      )
    );

    const newCombinations = combinations.filter(combo => {
      const fp = combo.map(av => av.id).sort((a, b) => a - b).join(',');
      return !existingFingerprints.has(fp);
    });

    if (newCombinations.length === 0) {
      this.notificationService.showError('All combinations already exist.');
      return;
    }

    this.saving = true;
    let created = 0;
    let failed = 0;
    const total = newCombinations.length;

    const createNext = (index: number) => {
      if (index >= total) {
        this.saving = false;
        this.loadVariants();
        if (failed === 0) {
          this.notificationService.showSuccess(`Generated ${created} variant${created !== 1 ? 's' : ''}.`);
        } else {
          this.notificationService.showError(`Generated ${created}, failed ${failed}.`);
        }
        return;
      }
      const combo = newCombinations[index];
      this.locationService.createProductVariant(this.productId!, {
        attribute_value_ids: combo.map(av => av.id),
      }).subscribe({
        next: () => { created++; createNext(index + 1); },
        error: () => { failed++; createNext(index + 1); },
      });
    };

    createNext(0);
  }

  private cartesianProduct(sets: ProductAttributeValue[][]): ProductAttributeValue[][] {
    return sets.reduce<ProductAttributeValue[][]>(
      (acc, set) => acc.flatMap(combo => set.map(val => [...combo, val])),
      [[]]
    );
  }

  // --- Helpers ---

  getVariantLabel(variant: ProductVariant): string {
    if (!variant.attributeValues?.length) return `Variant #${variant.id}`;
    return variant.attributeValues
      .slice()
      .sort((a, b) => (a.attribute?.name ?? '').localeCompare(b.attribute?.name ?? ''))
      .map(av => av.value)
      .join(' / ');
  }

  getEffectivePrice(variant: ProductVariant, basePrice: number | null | undefined): string {
    const p = variant.price_override ?? basePrice;
    return p != null ? `$${p.toFixed(2)}` : '—';
  }

  trackById(_: number, item: { id: number }): number {
    return item.id;
  }
}
