import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../config/database';

/**
 * Questions to Ask Spindly and their answers. They don't show who asked, as the chat's notice and the privacy
 * policy promise: never add a user, conversation or exact time. Save with logChat() in utils/aiChatLog.ts.
 */
class AiChatLog extends Model {
  public id!: string;
  public brand_id!: number;
  public logged_on!: string;
  public question!: string;
  public answer!: string;
}

AiChatLog.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    brand_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    logged_on: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    question: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    answer: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'ai_chat_log',
    timestamps: false,
  }
);

export default AiChatLog;
