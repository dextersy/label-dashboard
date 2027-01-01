import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database';

export type SecurityLogCategory = 'view' | 'export' | 'change' | 'denied' | 'login';

/**
 * Who opened, exported or changed sensitive data. Holds only what was accessed, never the data itself.
 * Written by utils/securityLog.ts and deleted after RETENTION_DAYS.
 */
class SecurityLog extends Model {
  public id!: string;
  public logged_at!: Date;
  public user_id!: number | null;
  public brand_id!: number | null;
  public category!: SecurityLogCategory;
  public action!: string;
  public path!: string | null;
  public details!: string | null;
  public status_code!: number | null;
  public ip!: string | null;
  public user_agent!: string | null;
}

SecurityLog.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    logged_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    user_id: { type: DataTypes.INTEGER, allowNull: true },
    brand_id: { type: DataTypes.INTEGER, allowNull: true },
    category: { type: DataTypes.STRING(20), allowNull: false },
    action: { type: DataTypes.STRING(50), allowNull: false },
    path: { type: DataTypes.STRING(255), allowNull: true },
    details: { type: DataTypes.STRING(255), allowNull: true },
    status_code: { type: DataTypes.INTEGER, allowNull: true },
    ip: { type: DataTypes.STRING(45), allowNull: true },
    user_agent: { type: DataTypes.STRING(255), allowNull: true },
  },
  { sequelize, tableName: 'security_log', timestamps: false }
);

export default SecurityLog;
