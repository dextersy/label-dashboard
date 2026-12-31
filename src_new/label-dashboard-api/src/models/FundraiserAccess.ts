import { DataTypes, Model, Optional } from 'sequelize';
import { sequelize } from '../config/database';

type AccessStatus = 'Pending' | 'Invited' | 'Accepted';
type AccessRole = 'viewer' | 'manager';

interface FundraiserAccessAttributes {
  fundraiser_id: number;
  user_id: number;
  invite_email: string;
  role: AccessRole;
  status: AccessStatus;
  invite_hash?: string | null;
}

interface FundraiserAccessCreationAttributes extends Optional<FundraiserAccessAttributes,
  'role' | 'status' | 'invite_hash'> {}

class FundraiserAccess extends Model<FundraiserAccessAttributes, FundraiserAccessCreationAttributes> implements FundraiserAccessAttributes {
  public fundraiser_id!: number;
  public user_id!: number;
  public invite_email!: string;
  public role!: AccessRole;
  public status!: AccessStatus;
  public invite_hash?: string | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

FundraiserAccess.init(
  {
    fundraiser_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
    user_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      primaryKey: true,
    },
    invite_email: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    role: {
      type: DataTypes.ENUM('viewer', 'manager'),
      allowNull: false,
      defaultValue: 'viewer',
    },
    status: {
      type: DataTypes.ENUM('Pending', 'Invited', 'Accepted'),
      allowNull: false,
      defaultValue: 'Invited',
    },
    invite_hash: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'fundraiser_access',
    timestamps: true,
    underscored: true,
  }
);

export default FundraiserAccess;
