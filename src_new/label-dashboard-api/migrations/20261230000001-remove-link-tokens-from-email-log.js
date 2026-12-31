'use strict';

// Brand admins can read the email log, so remove the tokens of invite, password reset and sign-in links
// from emails that were logged before removeLinkTokens() (src/utils/emailService.ts) covered them.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      UPDATE email_attempt
      SET body = regexp_replace(body, '([?&#;](hash|token|code|link)=)[A-Za-z0-9_-]{20,}', '\\1removed', 'g')
      WHERE body ~ '[?&#;](hash|token|code|link)=[A-Za-z0-9_-]{20,}'
    `);
  },

  // The removed tokens can't be restored
  async down() {},
};
