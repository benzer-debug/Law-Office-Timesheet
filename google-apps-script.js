/**
 * Google Apps Script — Hardened Timesheet Email Relay
 *
 * SECURITY SETUP (Project Settings -> Script Properties):
 *   1. API_SECRET         : Strong shared secret required in payload.apiSecret
 *   2. ALLOWED_RECIPIENTS : Optional comma-separated list of approved HR/payroll emails
 *   3. ALLOWED_DOMAINS    : Optional comma-separated list of approved email domains
 */
function doPost(e) {
  try {
    let data;

    if (e.postData && e.postData.contents) {
      const contents = e.postData.contents;
      const decoded = decodeURIComponent(contents);
      const payloadMatch = decoded.match(/payload=(.+)$/);

      if (payloadMatch && payloadMatch[1]) {
        data = JSON.parse(payloadMatch[1]);
      } else {
        throw new Error('Could not parse payload from request');
      }
    } else if (e.parameter && e.parameter.payload) {
      data = JSON.parse(e.parameter.payload);
    } else {
      throw new Error('No payload found in request');
    }

    const props = PropertiesService.getScriptProperties();
    const configuredSecret = (props.getProperty('API_SECRET') || '').trim();
    if (configuredSecret && data.apiSecret !== configuredSecret) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, error: 'Unauthorized request' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    const recipientEmail = String(data.recipientEmail || '').trim();
    if (!recipientEmail || !data.pdfBase64) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, error: 'Missing recipientEmail or pdfBase64' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, error: 'Invalid recipient email format' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    const allowedRecipients = (props.getProperty('ALLOWED_RECIPIENTS') || '')
      .split(',')
      .map(function (v) { return v.trim().toLowerCase(); })
      .filter(Boolean);
    const allowedDomains = (props.getProperty('ALLOWED_DOMAINS') || '')
      .split(',')
      .map(function (v) { return v.trim().toLowerCase(); })
      .filter(Boolean);

    if (allowedRecipients.length > 0 || allowedDomains.length > 0) {
      const lowerEmail = recipientEmail.toLowerCase();
      const domain = lowerEmail.split('@')[1] || '';
      const permitted = allowedRecipients.indexOf(lowerEmail) !== -1 ||
                        allowedDomains.indexOf(domain) !== -1;
      if (!permitted) {
        return ContentService.createTextOutput(
          JSON.stringify({ success: false, error: 'Recipient not permitted by firm policy' })
        ).setMimeType(ContentService.MimeType.JSON);
      }
    }

    const decodedBytes = Utilities.base64Decode(data.pdfBase64);
    if (!decodedBytes || decodedBytes.length === 0 || decodedBytes.length > 5 * 1024 * 1024) {
      return ContentService.createTextOutput(
        JSON.stringify({ success: false, error: 'Invalid PDF size (max 5 MB)' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    const pdfBlob = Utilities.newBlob(
      decodedBytes,
      'application/pdf',
      String(data.filename || 'timesheet.pdf').replace(/[^a-zA-Z0-9._-]/g, '_')
    );

    const emailBody = `
${String(data.message || '').slice(0, 2000)}

---
Employee: ${String(data.employeeName || 'Employee').slice(0, 120)}
Period: ${String(data.startDate || '')} to ${String(data.endDate || '')}
Sent from: Law Office Timesheet App
`;

    GmailApp.sendEmail(
      recipientEmail,
      String(data.subject || 'Timesheet Report').slice(0, 150),
      emailBody.trim(),
      {
        attachments: [pdfBlob]
      }
    );

    return ContentService.createTextOutput(
      JSON.stringify({
        success: true,
        message: `Email sent to ${recipientEmail}`
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    Logger.log('Error:', error.toString());
    return ContentService.createTextOutput(
      JSON.stringify({ success: false, error: error.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}
