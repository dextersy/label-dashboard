import { sequelize } from '../config/database';

// Import all models
import AudienceUser from './AudienceUser';
import User from './User';
import Brand from './Brand';
import Artist from './Artist';
import Release from './Release';
import ReleaseArtist from './ReleaseArtist';
import Event from './Event';
import EventReferrer from './EventReferrer';
import Ticket from './Ticket';
import TicketType from './TicketType';
import Payment from './Payment';
import PaymentMethod from './PaymentMethod';
import Earning from './Earning';
import Royalty from './Royalty';
import RecuperableExpense from './RecuperableExpense';
import ArtistImage from './ArtistImage';
import ArtistDocument from './ArtistDocument';
import ArtistAccess from './ArtistAccess';
import Domain from './Domain';
import AiChatLog from './AiChatLog';
import LoginAttempt from './LoginAttempt';
import SecurityLog from './SecurityLog';
import EmailAttempt from './EmailAttempt';
import LabelPaymentMethod from './LabelPaymentMethod';
import LabelPayment from './LabelPayment';
import Song from './Song';
import ReleaseSong from './ReleaseSong';
import SongCollaborator from './SongCollaborator';
import SongAuthor from './SongAuthor';
import SongComposer from './SongComposer';
import Songwriter from './Songwriter';
import Fundraiser from './Fundraiser';
import Donation from './Donation';
import SyncLicensingPitch from './SyncLicensingPitch';
import SyncLicensingPitchSong from './SyncLicensingPitchSong';
import PressCampaign from './PressCampaign';
import PressCampaignArtistPhoto from './PressCampaignArtistPhoto';
import PressCampaignLink from './PressCampaignLink';
import WalkInType from './WalkInType';
import WalkInTransaction from './WalkInTransaction';
import WalkInTransactionItem from './WalkInTransactionItem';
import Notification from './Notification';
import EventTag from './EventTag';
import EventTagMapping from './EventTagMapping';
import WristbandColor from './WristbandColor';
import WristbandOrder from './WristbandOrder';
import WristbandOrderItem from './WristbandOrderItem';
import EventWristbandSettings from './EventWristbandSettings';
import SavedDeliveryAddress from './SavedDeliveryAddress';
import EventAddOnPayment from './EventAddOnPayment';
import EventLike from './EventLike';
import AudienceFollow from './AudienceFollow';
import Plan from './Plan';
import BrandPlan from './BrandPlan';
import ReleaseTask from './ReleaseTask';
import ReleaseTaskTemplate from './ReleaseTaskTemplate';
import ReleaseTaskTemplateItem from './ReleaseTaskTemplateItem';
import BrandHiddenTemplate from './BrandHiddenTemplate';
import AudiencePointTransaction from './AudiencePointTransaction';
import AudienceEmailPreference from './AudienceEmailPreference';
import EventAccess from './EventAccess';
import EventBrandCollaboration from './EventBrandCollaboration';
import PressCampaignAccess from './PressCampaignAccess';
import PressCampaignBrandCollaboration from './PressCampaignBrandCollaboration';
import FundraiserAccess from './FundraiserAccess';
import FundraiserBrandCollaboration from './FundraiserBrandCollaboration';
import AudienceConnection from './AudienceConnection';
import AudienceNotification from './AudienceNotification';
import AudiencePushNotifPreference from './AudiencePushNotifPreference';
import EventDay from './EventDay';
import TicketTypeDay from './TicketTypeDay';
import TicketScanLog from './TicketScanLog';
import Product from './Product';
import ProductImage from './ProductImage';
import ProductArtist from './ProductArtist';
import ProductCategory from './ProductCategory';
import ProductProductCategory from './ProductProductCategory';
import ProductAttribute from './ProductAttribute';
import ProductAttributeValue from './ProductAttributeValue';
import ProductVariant from './ProductVariant';
import ProductVariantAttribute from './ProductVariantAttribute';
import Location from './Location';
import ProductInventory from './ProductInventory';
import InventoryTransaction from './InventoryTransaction';
import SyncIgnoreExternal from './SyncIgnoreExternal';

// Define relationships
// Brand relationships
Brand.hasMany(User, { foreignKey: 'brand_id', as: 'users' });
Brand.hasMany(Artist, { foreignKey: 'brand_id', as: 'artists' });
Brand.hasMany(Event, { foreignKey: 'brand_id', as: 'events' });
Brand.hasMany(Release, { foreignKey: 'brand_id', as: 'releases' });
Brand.hasMany(RecuperableExpense, { foreignKey: 'brand_id', as: 'expenses' });
Brand.hasMany(LoginAttempt, { foreignKey: 'brand_id', as: 'loginAttempts' });
Brand.hasMany(EmailAttempt, { foreignKey: 'brand_id', as: 'emailAttempts' });
Brand.hasMany(Domain, { foreignKey: 'brand_id', as: 'domains' });
Brand.hasMany(LabelPaymentMethod, { foreignKey: 'brand_id', as: 'labelPaymentMethods' });
Brand.hasMany(LabelPayment, { foreignKey: 'brand_id', as: 'labelPayments' });
Brand.hasMany(Fundraiser, { foreignKey: 'brand_id', as: 'fundraisers' });

// Plan / BrandPlan relationships
Plan.hasMany(BrandPlan, { foreignKey: 'plan_id', as: 'brandPlans' });
BrandPlan.belongsTo(Plan, { foreignKey: 'plan_id', as: 'plan' });
Brand.hasMany(BrandPlan, { foreignKey: 'brand_id', as: 'brandPlans' });
BrandPlan.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });

// Brand self-referencing relationships for parent-child hierarchy
Brand.hasMany(Brand, { foreignKey: 'parent_brand', as: 'childBrands' });
Brand.belongsTo(Brand, { foreignKey: 'parent_brand', as: 'parentBrand' });

// User relationships
User.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
User.hasMany(LoginAttempt, { foreignKey: 'user_id', as: 'loginAttempts' });
User.belongsToMany(Artist, { 
  through: ArtistAccess, 
  foreignKey: 'user_id', 
  otherKey: 'artist_id',
  as: 'artistAccess' 
});

// Artist relationships
Artist.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Artist.hasMany(Payment, { foreignKey: 'artist_id', as: 'payments' });
Artist.hasMany(PaymentMethod, { foreignKey: 'artist_id', as: 'paymentMethods' });
Artist.hasMany(Royalty, { foreignKey: 'artist_id', as: 'royalties' });
Artist.hasMany(ArtistImage, { foreignKey: 'artist_id', as: 'images' });
Artist.hasMany(ArtistDocument, { foreignKey: 'artist_id', as: 'documents' });
Artist.belongsToMany(User, { 
  through: ArtistAccess, 
  foreignKey: 'artist_id', 
  otherKey: 'user_id',
  as: 'userAccess' 
});
Artist.hasMany(ReleaseArtist, { foreignKey: 'artist_id', as: 'releaseArtists' });
Artist.belongsToMany(Release, { 
  through: ReleaseArtist, 
  foreignKey: 'artist_id', 
  otherKey: 'release_id',
  as: 'releases' 
});
Artist.belongsTo(ArtistImage, { foreignKey: 'profile_photo_id', as: 'profilePhotoImage' });

// ReleaseTaskTemplate relationships
ReleaseTaskTemplate.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
ReleaseTaskTemplate.belongsTo(User, { foreignKey: 'created_by_user_id', as: 'createdByUser' });
ReleaseTaskTemplate.hasMany(ReleaseTaskTemplateItem, { foreignKey: 'template_id', as: 'items', onDelete: 'CASCADE' });
ReleaseTaskTemplateItem.belongsTo(ReleaseTaskTemplate, { foreignKey: 'template_id', as: 'template' });
BrandHiddenTemplate.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
BrandHiddenTemplate.belongsTo(ReleaseTaskTemplate, { foreignKey: 'template_id', as: 'template' });

// ReleaseTask relationships
Release.hasMany(ReleaseTask, { foreignKey: 'release_id', as: 'tasks' });
ReleaseTask.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
ReleaseTask.belongsTo(User, { foreignKey: 'assigned_user_id', as: 'assignedUser' });
ReleaseTask.belongsTo(User, { foreignKey: 'created_by_user_id', as: 'createdByUser' });
ReleaseTask.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });

// Release relationships
Release.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Release.hasMany(Earning, { foreignKey: 'release_id', as: 'earnings' });
Release.hasMany(Royalty, { foreignKey: 'release_id', as: 'royalties' });
Release.hasMany(RecuperableExpense, { foreignKey: 'release_id', as: 'expenses' });
Release.hasMany(ReleaseArtist, { foreignKey: 'release_id', as: 'releaseArtists' });
Release.belongsToMany(Artist, {
  through: ReleaseArtist,
  foreignKey: 'release_id',
  otherKey: 'artist_id',
  as: 'artists'
});
Release.belongsToMany(Song, {
  through: ReleaseSong,
  foreignKey: 'release_id',
  otherKey: 'song_id',
  as: 'songs'
});
Release.hasMany(ReleaseSong, { foreignKey: 'release_id', as: 'releaseSongs' });

// ReleaseArtist relationships
ReleaseArtist.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
ReleaseArtist.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });

// EventTag / EventTagMapping relationships
Event.belongsToMany(EventTag, { through: EventTagMapping, foreignKey: 'event_id', otherKey: 'tag_id', as: 'tags' });
EventTag.belongsToMany(Event, { through: EventTagMapping, foreignKey: 'tag_id', otherKey: 'event_id', as: 'events' });
EventTag.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Brand.hasMany(EventTag, { foreignKey: 'brand_id', as: 'eventTags' });

// EventDay relationships
Event.hasMany(EventDay, { foreignKey: 'event_id', as: 'days', onDelete: 'CASCADE' });
EventDay.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventDay.belongsToMany(TicketType, { through: TicketTypeDay, foreignKey: 'event_day_id', otherKey: 'ticket_type_id', as: 'ticketTypes' });
EventDay.hasMany(TicketScanLog, { foreignKey: 'event_day_id', as: 'scanLogs' });

// TicketTypeDay relationships
TicketType.belongsToMany(EventDay, { through: TicketTypeDay, foreignKey: 'ticket_type_id', otherKey: 'event_day_id', as: 'days' });

// TicketScanLog relationships
Ticket.hasMany(TicketScanLog, { foreignKey: 'ticket_id', as: 'scanLogs' });
TicketScanLog.belongsTo(Ticket, { foreignKey: 'ticket_id', as: 'ticket' });
TicketScanLog.belongsTo(EventDay, { foreignKey: 'event_day_id', as: 'eventDay' });

// Event relationships
Event.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Event.hasMany(Ticket, { foreignKey: 'event_id', as: 'tickets' });
Event.hasMany(EventReferrer, { foreignKey: 'event_id', as: 'referrers' });
Event.hasMany(TicketType, { foreignKey: 'event_id', as: 'ticketTypes' });
Event.hasMany(WalkInType, { foreignKey: 'event_id', as: 'walkInTypes' });
Event.hasMany(WalkInTransaction, { foreignKey: 'event_id', as: 'walkInTransactions' });
Event.hasMany(WristbandOrder, { foreignKey: 'event_id', as: 'wristbandOrders' });
Event.hasOne(EventWristbandSettings, { foreignKey: 'event_id', as: 'wristbandSettings' });

// WristbandOrder relationships
WristbandOrder.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
WristbandOrder.belongsTo(User, { foreignKey: 'created_by', as: 'creator' });
WristbandOrder.hasMany(WristbandOrderItem, { foreignKey: 'order_id', as: 'items' });

// WristbandOrderItem relationships
WristbandOrderItem.belongsTo(WristbandOrder, { foreignKey: 'order_id', as: 'order' });
WristbandOrderItem.belongsTo(WristbandColor, { foreignKey: 'wristband_color_id', as: 'color' });

// EventWristbandSettings relationships
EventWristbandSettings.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });

// SavedDeliveryAddress relationships
SavedDeliveryAddress.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
User.hasMany(SavedDeliveryAddress, { foreignKey: 'user_id', as: 'savedDeliveryAddresses' });

// EventAddOnPayment relationships
EventAddOnPayment.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventAddOnPayment.belongsTo(User, { foreignKey: 'created_by', as: 'creator' });
Event.hasMany(EventAddOnPayment, { foreignKey: 'event_id', as: 'addOnPayments' });

// EventReferrer relationships
EventReferrer.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventReferrer.hasMany(Ticket, { foreignKey: 'referrer_id', as: 'tickets' });

// Ticket relationships
Ticket.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
Ticket.belongsTo(EventReferrer, { foreignKey: 'referrer_id', as: 'referrer' });
Ticket.belongsTo(TicketType, { foreignKey: 'ticket_type_id', as: 'ticketType' });
Ticket.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });

// AudienceUser relationships
AudienceUser.hasMany(Ticket, { foreignKey: 'audience_user_id', as: 'tickets' });
AudienceUser.hasMany(EventLike, { foreignKey: 'audience_user_id', as: 'eventLikes' });
AudienceUser.hasMany(AudienceFollow, { foreignKey: 'audience_user_id', as: 'follows' });
AudienceUser.hasMany(AudiencePointTransaction, { foreignKey: 'audience_user_id', as: 'pointTransactions' });
AudiencePointTransaction.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });
AudienceUser.hasOne(AudienceEmailPreference, { foreignKey: 'audience_user_id', as: 'emailPreference' });
AudienceEmailPreference.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });
AudienceUser.hasOne(AudiencePushNotifPreference, { foreignKey: 'audience_user_id', as: 'pushNotifPreference' });
AudiencePushNotifPreference.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });

// AudienceConnection relationships
AudienceConnection.belongsTo(AudienceUser, { foreignKey: 'requester_id', as: 'requester' });
AudienceConnection.belongsTo(AudienceUser, { foreignKey: 'addressee_id', as: 'addressee' });
AudienceUser.hasMany(AudienceConnection, { foreignKey: 'requester_id', as: 'sentConnections' });
AudienceUser.hasMany(AudienceConnection, { foreignKey: 'addressee_id', as: 'receivedConnections' });

// AudienceNotification relationships
AudienceNotification.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });
AudienceNotification.belongsTo(AudienceUser, { foreignKey: 'actor_id', as: 'actor' });
AudienceUser.hasMany(AudienceNotification, { foreignKey: 'audience_user_id', as: 'audienceNotifications' });

// AudienceFollow relationships
AudienceFollow.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });
AudienceFollow.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Brand.hasMany(AudienceFollow, { foreignKey: 'brand_id', as: 'audienceFollows' });

// EventLike relationships
EventLike.belongsTo(AudienceUser, { foreignKey: 'audience_user_id', as: 'audienceUser' });
EventLike.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
Event.hasMany(EventLike, { foreignKey: 'event_id', as: 'likes' });

// TicketType relationships
TicketType.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
TicketType.hasMany(Ticket, { foreignKey: 'ticket_type_id', as: 'tickets' });

// Payment relationships
Payment.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
Payment.belongsTo(PaymentMethod, { foreignKey: 'payment_method_id', as: 'paymentMethod' });

// PaymentMethod relationships
PaymentMethod.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
PaymentMethod.hasMany(Payment, { foreignKey: 'payment_method_id', as: 'payments' });

// Earning relationships
Earning.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
Earning.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
Earning.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });
Earning.hasMany(Royalty, { foreignKey: 'earning_id', as: 'royalties' });

// Song -> Earning relationship
Song.hasMany(Earning, { foreignKey: 'song_id', as: 'earnings' });
Song.hasMany(Royalty, { foreignKey: 'song_id', as: 'royalties' });

// Royalty relationships
Royalty.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
Royalty.belongsTo(Earning, { foreignKey: 'earning_id', as: 'earning' });
Royalty.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
Royalty.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
Royalty.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });

// RecuperableExpense relationships
RecuperableExpense.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
RecuperableExpense.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
RecuperableExpense.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });

// Product relationships
Product.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Product.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
Product.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
Product.hasMany(ProductImage, { foreignKey: 'product_id', as: 'images' });
Product.hasMany(ProductArtist, { foreignKey: 'product_id', as: 'productArtists' });
Product.hasMany(Earning, { foreignKey: 'product_id', as: 'earnings' });
Product.hasMany(Royalty, { foreignKey: 'product_id', as: 'royalties' });
Product.hasMany(RecuperableExpense, { foreignKey: 'product_id', as: 'expenses' });
Product.belongsToMany(Artist, {
  through: ProductArtist,
  foreignKey: 'product_id',
  otherKey: 'artist_id',
  as: 'artists'
});
Brand.hasMany(Product, { foreignKey: 'brand_id', as: 'products' });

// ProductImage relationships
ProductImage.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });

// ProductArtist relationships
ProductArtist.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
ProductArtist.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
Artist.hasMany(ProductArtist, { foreignKey: 'artist_id', as: 'productArtists' });
Artist.belongsToMany(Product, {
  through: ProductArtist,
  foreignKey: 'artist_id',
  otherKey: 'product_id',
  as: 'products'
});

// ProductAttribute relationships
ProductAttribute.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Brand.hasMany(ProductAttribute, { foreignKey: 'brand_id', as: 'productAttributes' });
ProductAttribute.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
Product.hasMany(ProductAttribute, { foreignKey: 'product_id', as: 'attributes' });
ProductAttribute.hasMany(ProductAttributeValue, { foreignKey: 'attribute_id', as: 'values', onDelete: 'CASCADE' });
ProductAttributeValue.belongsTo(ProductAttribute, { foreignKey: 'attribute_id', as: 'attribute' });

// ProductVariant relationships
ProductVariant.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
Product.hasMany(ProductVariant, { foreignKey: 'product_id', as: 'variants' });
ProductVariant.belongsToMany(ProductAttributeValue, {
  through: ProductVariantAttribute,
  foreignKey: 'variant_id',
  otherKey: 'attribute_value_id',
  as: 'attributeValues',
});
ProductAttributeValue.belongsToMany(ProductVariant, {
  through: ProductVariantAttribute,
  foreignKey: 'attribute_value_id',
  otherKey: 'variant_id',
  as: 'variants',
});
ProductVariant.hasMany(ProductVariantAttribute, { foreignKey: 'variant_id', as: 'variantAttributes' });
ProductVariantAttribute.belongsTo(ProductVariant, { foreignKey: 'variant_id', as: 'variant' });
ProductVariantAttribute.belongsTo(ProductAttributeValue, { foreignKey: 'attribute_value_id', as: 'attributeValue' });

// ProductVariant image relationship
ProductVariant.belongsTo(ProductImage, { foreignKey: 'image_id', as: 'image' });

// ProductInventory variant relationship
ProductInventory.belongsTo(ProductVariant, { foreignKey: 'variant_id', as: 'variant' });
ProductVariant.hasMany(ProductInventory, { foreignKey: 'variant_id', as: 'inventory' });

// InventoryTransaction variant relationship
InventoryTransaction.belongsTo(ProductVariant, { foreignKey: 'variant_id', as: 'variant' });
ProductVariant.hasMany(InventoryTransaction, { foreignKey: 'variant_id', as: 'inventoryTransactions' });

// Location relationships
Location.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Brand.hasMany(Location, { foreignKey: 'brand_id', as: 'locations' });
Location.hasMany(ProductInventory, { foreignKey: 'location_id', as: 'inventory' });
Location.hasMany(InventoryTransaction, { foreignKey: 'location_id', as: 'transactions' });

// ProductInventory relationships
ProductInventory.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
ProductInventory.belongsTo(Location, { foreignKey: 'location_id', as: 'location' });
Product.hasMany(ProductInventory, { foreignKey: 'product_id', as: 'inventory' });

// InventoryTransaction relationships
InventoryTransaction.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
InventoryTransaction.belongsTo(Location, { foreignKey: 'location_id', as: 'location' });
InventoryTransaction.belongsTo(Location, { foreignKey: 'related_location_id', as: 'relatedLocation' });
InventoryTransaction.belongsTo(User, { foreignKey: 'created_by_user_id', as: 'createdByUser' });
Product.hasMany(InventoryTransaction, { foreignKey: 'product_id', as: 'inventoryTransactions' });

// ProductCategory relationships
ProductCategory.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Brand.hasMany(ProductCategory, { foreignKey: 'brand_id', as: 'productCategories' });
Product.belongsToMany(ProductCategory, {
  through: ProductProductCategory,
  foreignKey: 'product_id',
  otherKey: 'category_id',
  as: 'categories',
});
ProductCategory.belongsToMany(Product, {
  through: ProductProductCategory,
  foreignKey: 'category_id',
  otherKey: 'product_id',
  as: 'products',
});
ProductProductCategory.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
ProductProductCategory.belongsTo(ProductCategory, { foreignKey: 'category_id', as: 'category' });

// ArtistImage relationships
ArtistImage.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });

// ArtistDocument relationships
ArtistDocument.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });

// ArtistAccess relationships
ArtistAccess.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
ArtistAccess.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

// EventAccess relationships
EventAccess.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventAccess.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
Event.hasMany(EventAccess, { foreignKey: 'event_id', as: 'collaborators' });
User.hasMany(EventAccess, { foreignKey: 'user_id', as: 'eventAccess' });

// EventBrandCollaboration relationships
EventBrandCollaboration.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
EventBrandCollaboration.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Event.hasMany(EventBrandCollaboration, { foreignKey: 'event_id', as: 'brandCollaborators' });
Brand.hasMany(EventBrandCollaboration, { foreignKey: 'brand_id', as: 'eventCollaborations' });

// PressCampaignAccess relationships
PressCampaignAccess.belongsTo(PressCampaign, { foreignKey: 'campaign_id', as: 'campaign' });
PressCampaignAccess.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
PressCampaign.hasMany(PressCampaignAccess, { foreignKey: 'campaign_id', as: 'collaborators' });
User.hasMany(PressCampaignAccess, { foreignKey: 'user_id', as: 'pressCampaignAccess' });

// PressCampaignBrandCollaboration relationships
PressCampaignBrandCollaboration.belongsTo(PressCampaign, { foreignKey: 'campaign_id', as: 'campaign' });
PressCampaignBrandCollaboration.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
PressCampaign.hasMany(PressCampaignBrandCollaboration, { foreignKey: 'campaign_id', as: 'brandCollaborators' });
Brand.hasMany(PressCampaignBrandCollaboration, { foreignKey: 'brand_id', as: 'pressCampaignCollaborations' });

// FundraiserAccess relationships
FundraiserAccess.belongsTo(Fundraiser, { foreignKey: 'fundraiser_id', as: 'fundraiser' });
FundraiserAccess.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
Fundraiser.hasMany(FundraiserAccess, { foreignKey: 'fundraiser_id', as: 'collaborators' });
User.hasMany(FundraiserAccess, { foreignKey: 'user_id', as: 'fundraiserAccess' });

// FundraiserBrandCollaboration relationships
FundraiserBrandCollaboration.belongsTo(Fundraiser, { foreignKey: 'fundraiser_id', as: 'fundraiser' });
FundraiserBrandCollaboration.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Fundraiser.hasMany(FundraiserBrandCollaboration, { foreignKey: 'fundraiser_id', as: 'brandCollaborators' });
Brand.hasMany(FundraiserBrandCollaboration, { foreignKey: 'brand_id', as: 'fundraiserCollaborations' });

// Domain relationships
Domain.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });

// LoginAttempt relationships
LoginAttempt.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
LoginAttempt.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });

// SecurityLog relationships. No constraints: entries outlive the user and brand.
SecurityLog.belongsTo(User, { foreignKey: 'user_id', as: 'user', constraints: false });
SecurityLog.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand', constraints: false });

// EmailAttempt relationships
EmailAttempt.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });

// LabelPaymentMethod relationships
LabelPaymentMethod.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
LabelPaymentMethod.hasMany(LabelPayment, { foreignKey: 'payment_method_id', as: 'labelPayments' });

// LabelPayment relationships
LabelPayment.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
LabelPayment.belongsTo(LabelPaymentMethod, { foreignKey: 'payment_method_id', as: 'paymentMethod' });

// Song relationships
Song.belongsToMany(Release, {
  through: ReleaseSong,
  foreignKey: 'song_id',
  otherKey: 'release_id',
  as: 'releases'
});
Song.hasMany(ReleaseSong, { foreignKey: 'song_id', as: 'releaseSongs' });
Song.hasMany(SongCollaborator, { foreignKey: 'song_id', as: 'collaborators' });
Song.hasMany(SongAuthor, { foreignKey: 'song_id', as: 'authors' });
Song.hasMany(SongComposer, { foreignKey: 'song_id', as: 'composers' });
Song.belongsToMany(Artist, {
  through: SongCollaborator,
  foreignKey: 'song_id',
  otherKey: 'artist_id',
  as: 'artistCollaborators'
});

// ReleaseSong relationships
ReleaseSong.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });
ReleaseSong.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });

// SongCollaborator relationships
SongCollaborator.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });
SongCollaborator.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });

// SongAuthor relationships
SongAuthor.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });
SongAuthor.belongsTo(Songwriter, { foreignKey: 'songwriter_id', as: 'songwriter' });

// SongComposer relationships
SongComposer.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });
SongComposer.belongsTo(Songwriter, { foreignKey: 'songwriter_id', as: 'songwriter' });

// Songwriter relationships
Songwriter.hasMany(SongAuthor, { foreignKey: 'songwriter_id', as: 'songAuthors' });
Songwriter.hasMany(SongComposer, { foreignKey: 'songwriter_id', as: 'songComposers' });

// Fundraiser relationships
Fundraiser.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
Fundraiser.hasMany(Donation, { foreignKey: 'fundraiser_id', as: 'donations' });

// Donation relationships
Donation.belongsTo(Fundraiser, { foreignKey: 'fundraiser_id', as: 'fundraiser' });

// SyncLicensingPitch relationships
SyncLicensingPitch.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
SyncLicensingPitch.belongsTo(User, { foreignKey: 'created_by', as: 'creator' });
SyncLicensingPitch.hasMany(SyncLicensingPitchSong, { foreignKey: 'pitch_id', as: 'pitchSongs' });
SyncLicensingPitch.belongsToMany(Song, {
  through: SyncLicensingPitchSong,
  foreignKey: 'pitch_id',
  otherKey: 'song_id',
  as: 'songs'
});

// SyncLicensingPitchSong relationships
SyncLicensingPitchSong.belongsTo(SyncLicensingPitch, { foreignKey: 'pitch_id', as: 'pitch' });
SyncLicensingPitchSong.belongsTo(Song, { foreignKey: 'song_id', as: 'song' });

// Song relationships to SyncLicensingPitch (reverse)
Song.belongsToMany(SyncLicensingPitch, {
  through: SyncLicensingPitchSong,
  foreignKey: 'song_id',
  otherKey: 'pitch_id',
  as: 'pitches'
});

// Brand relationships to SyncLicensingPitch
Brand.hasMany(SyncLicensingPitch, { foreignKey: 'brand_id', as: 'syncLicensingPitches' });

// PressCampaign relationships
PressCampaign.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
PressCampaign.belongsTo(User, { foreignKey: 'created_by', as: 'creator' });
PressCampaign.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist' });
PressCampaign.belongsTo(Release, { foreignKey: 'release_id', as: 'release' });
PressCampaign.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
PressCampaign.hasMany(PressCampaignArtistPhoto, { foreignKey: 'campaign_id', as: 'artistPhotos' });
PressCampaign.hasMany(PressCampaignLink, { foreignKey: 'campaign_id', as: 'links' });
Brand.hasMany(PressCampaign, { foreignKey: 'brand_id', as: 'pressCampaigns' });

// PressCampaignArtistPhoto relationships
PressCampaignArtistPhoto.belongsTo(PressCampaign, { foreignKey: 'campaign_id', as: 'campaign' });

// PressCampaignLink relationships
PressCampaignLink.belongsTo(PressCampaign, { foreignKey: 'campaign_id', as: 'campaign' });

// Notification relationships
Notification.belongsTo(User, { foreignKey: 'user_id', as: 'user' });
Notification.belongsTo(Brand, { foreignKey: 'brand_id', as: 'brand' });
User.hasMany(Notification, { foreignKey: 'user_id', as: 'notifications' });

// WalkInType relationships
WalkInType.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
WalkInType.hasMany(WalkInTransactionItem, { foreignKey: 'walk_in_type_id', as: 'transactionItems' });

// WalkInTransaction relationships
WalkInTransaction.belongsTo(Event, { foreignKey: 'event_id', as: 'event' });
WalkInTransaction.belongsTo(User, { foreignKey: 'registered_by', as: 'registeredByUser' });
WalkInTransaction.hasMany(WalkInTransactionItem, { foreignKey: 'walk_in_transaction_id', as: 'items' });

// WalkInTransactionItem relationships
WalkInTransactionItem.belongsTo(WalkInTransaction, { foreignKey: 'walk_in_transaction_id', as: 'transaction' });
WalkInTransactionItem.belongsTo(WalkInType, { foreignKey: 'walk_in_type_id', as: 'walkInType' });

// Export all models
export {
  sequelize,
  AudienceUser,
  User,
  Brand,
  Artist,
  Release,
  ReleaseArtist,
  Event,
  EventReferrer,
  Ticket,
  TicketType,
  Payment,
  PaymentMethod,
  Earning,
  Royalty,
  RecuperableExpense,
  ArtistImage,
  ArtistDocument,
  ArtistAccess,
  Domain,
  AiChatLog,
  LoginAttempt,
  SecurityLog,
  EmailAttempt,
  LabelPaymentMethod,
  LabelPayment,
  Song,
  ReleaseSong,
  SongCollaborator,
  SongAuthor,
  SongComposer,
  Songwriter,
  Fundraiser,
  Donation,
  SyncLicensingPitch,
  SyncLicensingPitchSong,
  PressCampaign,
  PressCampaignArtistPhoto,
  PressCampaignLink,
  WalkInType,
  WalkInTransaction,
  WalkInTransactionItem,
  Notification,
  EventTag,
  EventTagMapping,
  WristbandColor,
  WristbandOrder,
  WristbandOrderItem,
  EventWristbandSettings,
  SavedDeliveryAddress,
  EventAddOnPayment,
  EventLike,
  AudienceFollow,
  Plan,
  BrandPlan,
  ReleaseTask,
  ReleaseTaskTemplate,
  ReleaseTaskTemplateItem,
  BrandHiddenTemplate,
  AudiencePointTransaction,
  AudienceEmailPreference,
  EventAccess,
  EventBrandCollaboration,
  PressCampaignAccess,
  PressCampaignBrandCollaboration,
  FundraiserAccess,
  FundraiserBrandCollaboration,
  AudienceConnection,
  AudienceNotification,
  AudiencePushNotifPreference,
  EventDay,
  TicketTypeDay,
  TicketScanLog,
  Product,
  ProductImage,
  ProductArtist,
  ProductCategory,
  ProductProductCategory,
  ProductAttribute,
  ProductAttributeValue,
  ProductVariant,
  ProductVariantAttribute,
  Location,
  ProductInventory,
  InventoryTransaction,
  SyncIgnoreExternal,
};

// Initialize database connection
export const initializeDatabase = async () => {
  try {
    await sequelize.authenticate();
    console.log('✅ Database connection established successfully.');
    
    // Skip auto-sync in production and development - use migrations instead
    if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'development') {
      await sequelize.sync({ force: false });
      console.log('✅ Database models synchronized.');
    } else {
      console.log('✅ Auto-sync disabled: Using migrations instead.');
    }
    
    return true;
  } catch (error) {
    console.error('❌ Unable to connect to the database:', error);
    return false;
  }
};