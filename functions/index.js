const functions = require('firebase-functions');
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

// Initialize Firebase Admin
admin.initializeApp();

const MAX_PDF_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_BACKFILL_DAYS = 93; // ~1 quarter safety cap

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_EMAIL || '',
    pass: process.env.GMAIL_PASSWORD || ''
  }
});

function isValidEmail(value) {
  return (
    typeof value === 'string' &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
  );
}

function isValidDateString(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isValidTimeString(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);
}

function parseTimeToMinutes(value) {
  if (!isValidTimeString(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Canonical Admin check: checks Firebase Auth Custom Claims first, then /users/{uid}.
 * Eliminates split-brain RBAC between /users and /employees.
 */
async function requireAdmin(context) {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }

  if (context.auth.token && context.auth.token.role === 'admin') {
    return context.auth.uid;
  }

  const userDoc = await admin.firestore().collection('users').doc(context.auth.uid).get();
  const role = userDoc.exists ? (userDoc.data().role || 'employee') : 'employee';

  if (role !== 'admin') {
    throw new functions.https.HttpsError('permission-denied', 'Admin privileges are required.');
  }

  return context.auth.uid;
}

function isRecipientAllowed(recipientEmail) {
  const email = recipientEmail.trim().toLowerCase();
  const allowedEmailsRaw = process.env.ALLOWED_EMAIL_RECIPIENTS || '';
  const allowedDomainsRaw = process.env.ALLOWED_EMAIL_DOMAINS || '';

  const allowedEmails = allowedEmailsRaw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const allowedDomains = allowedDomainsRaw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (allowedEmails.length === 0 && allowedDomains.length === 0) {
    return true;
  }

  if (allowedEmails.includes(email)) {
    return true;
  }

  const domain = email.split('@')[1] || '';
  return allowedDomains.includes(domain);
}

/**
 * Admin-Provisioned Account Onboarding
 * Atomically reserves username, creates Auth account, assigns Custom Claims,
 * and writes synced /users/{uid}, /employees/{uid}, and /usernames/{username} records.
 */
exports.createEmployeeAccount = functions.https.onCall(async (data, context) => {
  const adminUid = await requireAdmin(context);

  const firstName = String(data?.firstName || '').trim().slice(0, 60);
  const middleName = String(data?.middleName || '').trim().slice(0, 60);
  const lastName = String(data?.lastName || '').trim().slice(0, 60);
  const phoneNumber = String(data?.phoneNumber || '').trim().slice(0, 30);
  const email = String(data?.email || '').trim().toLowerCase();
  const username = String(data?.username || '').trim();
  const password = String(data?.password || '');
  const role = ['employee', 'manager', 'admin'].includes(data?.role) ? data.role : 'employee';
  const position = String(data?.position || '').trim().slice(0, 80);
  const department = String(data?.department || '').trim().slice(0, 80);
  const teamId = data?.teamId ? String(data.teamId).trim().slice(0, 60) : null;
  const dailyRate = Number.isFinite(Number(data?.dailyRate)) && Number(data.dailyRate) >= 0
    ? Number(data.dailyRate)
    : 800;

  if (!firstName || !lastName || !phoneNumber || !email || !username || !password) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'All required employee fields must be provided.'
    );
  }
  if (!isValidEmail(email)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid email address.');
  }
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Username must be 3–40 characters (letters, numbers, ., _, -).'
    );
  }
  if (
    password.length < 8 ||
    !/[A-Z]/.test(password) ||
    !/[a-z]/.test(password) ||
    !/[0-9]/.test(password)
  ) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Password must be at least 8 characters with uppercase, lowercase, and a number.'
    );
  }

  const db = admin.firestore();
  const usernameRef = db.collection('usernames').doc(username);
  const existingUsername = await usernameRef.get();
  if (existingUsername.exists) {
    throw new functions.https.HttpsError(
      'already-exists',
      `Username "${username}" is already taken.`
    );
  }

  const fullName = [firstName, middleName, lastName].filter(Boolean).join(' ');
  let createdUser;
  try {
    createdUser = await admin.auth().createUser({
      email,
      password,
      displayName: fullName
    });
  } catch (error) {
    throw new functions.https.HttpsError(
      'already-exists',
      error.message || 'Could not create auth user.'
    );
  }

  try {
    await admin.auth().setCustomUserClaims(createdUser.uid, { role, teamId });

    const now = admin.firestore.FieldValue.serverTimestamp();
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(usernameRef);
      if (snap.exists) {
        throw new Error(`Username "${username}" was reserved concurrently.`);
      }
      tx.set(usernameRef, {
        email,
        uid: createdUser.uid,
        createdBy: adminUid,
        createdAt: now
      });
      tx.set(db.collection('users').doc(createdUser.uid), {
        firstName,
        middleName,
        lastName,
        phoneNumber,
        email,
        username,
        role,
        teamId,
        position,
        department,
        createdBy: adminUid,
        createdAt: now,
        updatedAt: now
      });
      tx.set(db.collection('employees').doc(createdUser.uid), {
        firstName,
        middleName,
        lastName,
        fullName,
        phoneNumber,
        email,
        username,
        role,
        teamId,
        position,
        department,
        dailyRate,
        hasTimesheets: false,
        createdBy: adminUid,
        createdAt: now,
        updatedAt: now
      });
    });

    return {
      success: true,
      uid: createdUser.uid,
      email,
      username,
      fullName,
      role
    };
  } catch (error) {
    // Roll back Auth user if Firestore provisioning failed
    await admin.auth().deleteUser(createdUser.uid).catch(() => {});
    throw new functions.https.HttpsError(
      'internal',
      error.message || 'Failed to provision employee account.'
    );
  }
});

/**
 * Admin-only employee offboarding (removes Auth user + directory/username mappings;
 * preserves immutable timesheet_audit ledger for payroll compliance).
 */
exports.deleteEmployeeAccount = functions.https.onCall(async (data, context) => {
  const adminUid = await requireAdmin(context);
  const targetUid = String(data?.targetUid || '').trim();

  if (!targetUid) {
    throw new functions.https.HttpsError('invalid-argument', 'targetUid is required.');
  }
  if (targetUid === adminUid) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Admins cannot delete their own account.'
    );
  }

  const db = admin.firestore();
  const batch = db.batch();
  batch.delete(db.collection('employees').doc(targetUid));
  batch.delete(db.collection('users').doc(targetUid));

  const usernamesSnap = await db.collection('usernames').where('uid', '==', targetUid).get();
  usernamesSnap.forEach((docSnap) => batch.delete(docSnap.ref));

  await batch.commit();
  await admin.auth().deleteUser(targetUid).catch((err) => {
    if (err.code !== 'auth/user-not-found') throw err;
  });

  return { success: true, uid: targetUid };
});

/**
 * Admin-only Password Reset Link Generator
 * Generates a one-time Firebase Auth password reset link so the Admin can hand it
 * directly to the requesting user. Writes non-sensitive audit metadata only (never
 * persists the secret reset URL or oobCode).
 */
exports.generateUserPasswordResetLink = functions.https.onCall(async (data, context) => {
  const adminUid = await requireAdmin(context);
  const targetUid = String(data?.targetUid || '').trim();
  const targetEmailInput = String(data?.targetEmail || '').trim().toLowerCase();

  if (!targetUid && !targetEmailInput) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'targetUid or targetEmail is required.'
    );
  }

  let userRecord;
  try {
    if (targetUid) {
      userRecord = await admin.auth().getUser(targetUid);
    } else {
      if (!isValidEmail(targetEmailInput)) {
        throw new functions.https.HttpsError('invalid-argument', 'Invalid email address.');
      }
      userRecord = await admin.auth().getUserByEmail(targetEmailInput);
    }
  } catch (error) {
    if (error instanceof functions.https.HttpsError) {
      throw error;
    }
    throw new functions.https.HttpsError(
      'not-found',
      'No Firebase Auth user found for the selected account.'
    );
  }

  if (!userRecord.email) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Selected user account does not have an email address configured.'
    );
  }

  const resetLink = await admin.auth().generatePasswordResetLink(userRecord.email);

  await admin.firestore().collection('password_reset_audit').add({
    targetUid: userRecord.uid,
    targetEmail: userRecord.email,
    targetName: String(userRecord.displayName || '').slice(0, 150),
    deliveryMethod: 'generated_link',
    actorUid: adminUid,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return {
    success: true,
    uid: userRecord.uid,
    email: userRecord.email,
    displayName: userRecord.displayName || '',
    resetLink
  };
});

/**
 * Send timesheet PDF via email
 * Authenticated endpoint with PDF validation and optional recipient allowlist
 */
exports.sendTimesheetEmail = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be logged in to send emails');
  }

  if (!process.env.GMAIL_EMAIL || !process.env.GMAIL_PASSWORD) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Email service is not configured on the server.'
    );
  }

  try {
    const recipientEmail = String(data?.recipientEmail || '').trim();
    const subject = String(data?.subject || 'Timesheet Report').trim().slice(0, 150);
    const message = String(data?.message || '').trim().slice(0, 2000);
    const pdfBase64 = String(data?.pdfBase64 || '');
    const employeeName = String(data?.employeeName || 'Employee').trim().slice(0, 120);
    const startDate = String(data?.startDate || '').trim();
    const endDate = String(data?.endDate || '').trim();

    if (!recipientEmail || !pdfBase64) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'Missing recipientEmail or PDF data'
      );
    }

    if (!isValidEmail(recipientEmail)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid recipient email format');
    }

    if (!isRecipientAllowed(recipientEmail)) {
      throw new functions.https.HttpsError(
        'permission-denied',
        'Recipient email is not on the firm-approved payroll allowlist.'
      );
    }

    const pdfBuffer = Buffer.from(pdfBase64, 'base64');
    if (pdfBuffer.length === 0 || pdfBuffer.length > MAX_PDF_BYTES) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'PDF attachment must be between 1 byte and 5 MB.'
      );
    }
    if (pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new functions.https.HttpsError(
        'invalid-argument',
        'Attachment is not a valid PDF document.'
      );
    }

    const safeFilePrefix = employeeName.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Employee';
    const filename = `${safeFilePrefix}_${startDate}_to_${endDate}.pdf`;

    const senderEmail = context.auth.token.email || context.auth.uid;
    const emailBody = `
${message}

---
Employee: ${employeeName}
Period: ${startDate} to ${endDate}
Sent by: ${senderEmail}
`;

    const mailOptions = {
      from: process.env.GMAIL_EMAIL,
      to: recipientEmail,
      subject: subject || 'Timesheet Report',
      text: emailBody.trim(),
      attachments: [
        {
          filename,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    };

    const info = await transporter.sendMail(mailOptions);
    console.warn('Email sent:', info.messageId);

    return {
      success: true,
      message: `Email sent successfully to ${recipientEmail}`,
      messageId: info.messageId
    };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) {
      throw error;
    }
    console.error('Error sending email:', error);
    throw new functions.https.HttpsError('internal', error.message || 'Failed to send email');
  }
});

/**
 * Test endpoint to verify Cloud Function is working
 */
exports.testFunction = functions.https.onCall(async (_data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required.');
  }
  return {
    status: 'Cloud Function is working',
    timestamp: new Date().toISOString()
  };
});

function getWeekdaysInRange(startDate, endDate) {
  const dates = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const lastDate = new Date(`${endDate}T00:00:00Z`);

  while (cursor <= lastDate) {
    const day = cursor.getUTCDay();
    if (day >= 1 && day <= 5) {
      dates.push(cursor.toISOString().split('T')[0]);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return dates;
}

exports.backfillEmployeeDailyLogs = functions.https.onCall(async (data, context) => {
  const adminUid = await requireAdmin(context);

  const currentYear = String(new Date().getUTCFullYear());
  const startDate = data?.startDate || `${currentYear}-01-01`;
  const endDate = data?.endDate || `${currentYear}-03-15`;
  const timeIn = data?.timeIn || '08:00';
  const timeOut = data?.timeOut || '17:00';

  if (!isValidDateString(startDate) || !isValidDateString(endDate)) {
    throw new functions.https.HttpsError('invalid-argument', 'Dates must be YYYY-MM-DD.');
  }
  if (startDate > endDate) {
    throw new functions.https.HttpsError('invalid-argument', 'startDate must be <= endDate.');
  }

  const spanDays = Math.round(
    (new Date(`${endDate}T00:00:00Z`) - new Date(`${startDate}T00:00:00Z`)) / (24 * 60 * 60 * 1000)
  ) + 1;
  if (spanDays > MAX_BACKFILL_DAYS) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `Backfill range cannot exceed ${MAX_BACKFILL_DAYS} days per call.`
    );
  }

  const inMinutes = parseTimeToMinutes(timeIn);
  const outMinutes = parseTimeToMinutes(timeOut);
  if (inMinutes === null || outMinutes === null) {
    throw new functions.https.HttpsError('invalid-argument', 'Times must be HH:MM (24-hour).');
  }
  if (outMinutes <= inMinutes) {
    throw new functions.https.HttpsError('invalid-argument', 'timeOut must be later than timeIn.');
  }

  const weekdayDates = getWeekdaysInRange(startDate, endDate);
  if (weekdayDates.length === 0) {
    return {
      success: true,
      created: 0,
      skipped: 0,
      employeesProcessed: 0,
      weekdays: 0
    };
  }

  const usersSnap = await admin.firestore().collection('users').get();
  const employeeUids = [];

  usersSnap.forEach((docSnap) => {
    const userData = docSnap.data() || {};
    const role = userData.role || 'employee';
    if (role === 'employee') {
      employeeUids.push(docSnap.id);
    }
  });

  if (employeeUids.length === 0) {
    return {
      success: true,
      created: 0,
      skipped: 0,
      employeesProcessed: 0,
      weekdays: weekdayDates.length
    };
  }

  const existingLogsSnap = await admin
    .firestore()
    .collection('daily_logs')
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .get();

  const existingKeys = new Set();
  existingLogsSnap.forEach((docSnap) => {
    const log = docSnap.data() || {};
    if (log.uid && log.date) {
      existingKeys.add(`${log.uid}__${log.date}`);
    }
  });

  const now = admin.firestore.FieldValue.serverTimestamp();
  const writes = [];
  let skipped = 0;

  for (const uid of employeeUids) {
    for (const date of weekdayDates) {
      const key = `${uid}__${date}`;
      if (existingKeys.has(key)) {
        skipped += 1;
        continue;
      }

      writes.push({
        uid,
        userId: uid,
        date,
        timeIn,
        timeOut,
        note: 'Admin historical backfill',
        source: 'admin_backfill',
        backfilledBy: adminUid,
        createdAt: now,
        updatedAt: now
      });
    }
  }

  const BATCH_LIMIT = 450;
  for (let index = 0; index < writes.length; index += BATCH_LIMIT) {
    const chunk = writes.slice(index, index + BATCH_LIMIT);
    const batch = admin.firestore().batch();

    chunk.forEach((payload) => {
      const ref = admin.firestore().collection('daily_logs').doc();
      batch.set(ref, payload);
    });

    await batch.commit();
  }

  return {
    success: true,
    created: writes.length,
    skipped,
    employeesProcessed: employeeUids.length,
    weekdays: weekdayDates.length,
    startDate,
    endDate,
    timeIn,
    timeOut
  };
});
