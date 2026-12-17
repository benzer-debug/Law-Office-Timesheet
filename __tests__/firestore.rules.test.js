/**
 * @jest-environment node
 */

import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
  doc,
  deleteDoc,
  getDoc,
  setDoc,
  writeBatch
} from 'firebase/firestore';

const projectId = 'law-office-apps-rules-test';
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
const hasEmulator = Boolean(emulatorHost);
const runIfEmulator = hasEmulator ? describe : describe.skip;

let testEnv;

runIfEmulator('Firestore Security Rules', () => {
  beforeAll(async () => {
    const [host, portRaw] = emulatorHost.split(':');
    const port = Number(portRaw || 8080);

    testEnv = await initializeTestEnvironment({
      projectId,
      firestore: {
        host,
        port,
        rules: fs.readFileSync('firestore.rules', 'utf8')
      }
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  afterEach(async () => {
    await testEnv.clearFirestore();
  });

  async function seedUser(userId, role = 'employee', teamId = 'team-a', hasTimesheets = false) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users', userId), { role, teamId });
      await setDoc(doc(db, 'employees', userId), { role, teamId, hasTimesheets });
    });
  }

  function validTimesheet(uid = 'emp-1') {
    return {
      uid,
      empName: 'Employee One',
      startDate: '2026-03-01',
      endDate: '2026-03-15',
      dailyRate: 800,
      otMultiplier: 1.25,
      timesheetData: [],
      totalAmount: 800,
      savedAt: new Date(),
      approvalStatus: 'draft',
      revisionNumber: 1
    };
  }

  function auditEvent(uid, sheetId, action, record, revision, previousRecord, actorUid = uid) {
    const event = {
      employeeUid: uid,
      sheetId,
      actorUid,
      action,
      startDate: record.startDate,
      endDate: record.endDate,
      occurredAt: new Date(),
      revision,
      totalAmount: record.totalAmount,
      approvalStatus: record.approvalStatus || 'draft',
      note: ''
    };
    if (previousRecord) event.previousRecord = previousRecord;
    return event;
  }

  async function createDraft(db, sheetId, record) {
    const batch = writeBatch(db);
    batch.set(doc(db, 'employees', record.uid, 'timesheets', sheetId), record);
    batch.set(doc(db, 'timesheet_audit', `${sheetId}_1`),
      auditEvent(record.uid, sheetId, 'created', record, 1));
    await batch.commit();
  }

  test('employee can create own valid daily log', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertSucceeds(setDoc(doc(db, 'daily_logs', 'log-1'), {
      uid: 'emp-1',
      userId: 'emp-1',
      date: '2026-03-11',
      timeIn: '09:00:00',
      timeOut: null,
      note: 'On time'
    }));
  });

  test('employee cannot create daily log for another user', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'daily_logs', 'log-2'), {
      uid: 'emp-2',
      userId: 'emp-2',
      date: '2026-03-11',
      timeIn: '09:00',
      timeOut: null
    }));
  });

  test('employee cannot create daily log with invalid time', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'daily_logs', 'log-3'), {
      uid: 'emp-1',
      userId: 'emp-1',
      date: '2026-03-11',
      timeIn: '25:99',
      timeOut: null
    }));
  });

  test('employee can read own monthly record but not another user record', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    await seedUser('emp-2', 'employee', 'team-b');

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'monthly_records', 'emp-1_2026-03'), {
        uid: 'emp-1',
        userId: 'emp-1',
        month: '03',
        year: 2026,
        monthKey: '2026-03',
        totalHours: 160,
        daysWorked: 20
      });
      await setDoc(doc(db, 'monthly_records', 'emp-2_2026-03'), {
        uid: 'emp-2',
        userId: 'emp-2',
        month: '03',
        year: 2026,
        monthKey: '2026-03',
        totalHours: 150,
        daysWorked: 19
      });
    });

    const emp1Db = testEnv.authenticatedContext('emp-1').firestore();

    await assertSucceeds(getDoc(doc(emp1Db, 'monthly_records', 'emp-1_2026-03')));
    await assertFails(getDoc(doc(emp1Db, 'monthly_records', 'emp-2_2026-03')));
  });

  test('employee can create own valid timesheet payload', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    const sheetId = '2026-03-01_2026-03-31';
    const record = {
      uid: 'emp-1',
      empName: 'Employee One',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      dailyRate: 800,
      otMultiplier: 1.25,
      timesheetData: [
        {
          date: '2026-03-01',
          timeIn: '09:00',
          timeOut: '18:00',
          task: 'Drafting',
          status: 'Present',
          amount: 800
        }
      ],
      salaryAdvances: [{ amount: 500 }],
      incentives: [{ amount: 300, source: 'Client A' }],
      bonuses: [{ amount: 200 }],
      totalAdvances: 500,
      totalIncentives: 300,
      totalBonuses: 200,
      totalAmount: 800,
      savedAt: new Date(),
      approvalStatus: 'draft',
      revisionNumber: 1
    };

    await assertSucceeds(createDraft(db, sheetId, record));
  });

  test('timesheet creation and deletion require a matching audit event', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();
    const sheetId = '2026-03-01_2026-03-15';
    const timesheetRef = doc(db, 'employees', 'emp-1', 'timesheets', sheetId);

    await assertFails(setDoc(timesheetRef, validTimesheet()));
    await createDraft(db, sheetId, validTimesheet());
    await assertFails(deleteDoc(timesheetRef));
  });

  test('submitted timesheets are locked to the employee until manager rejection', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    await seedUser('manager-1', 'manager', 'team-a');

    const employeeDb = testEnv.authenticatedContext('emp-1').firestore();
    const managerDb = testEnv.authenticatedContext('manager-1').firestore();
    const sheetId = '2026-03-01_2026-03-15';
    const timesheetRef = doc(employeeDb, 'employees', 'emp-1', 'timesheets', sheetId);
    const draft = validTimesheet();
    await createDraft(employeeDb, sheetId, draft);

    const submitted = {
      ...draft,
      approvalStatus: 'submitted',
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: '',
      revisionNumber: 2
    };
    const submitBatch = writeBatch(employeeDb);
    submitBatch.set(timesheetRef, submitted);
    submitBatch.set(doc(employeeDb, 'timesheet_audit', `${sheetId}_2`),
      auditEvent('emp-1', sheetId, 'submitted', submitted, 2, draft));
    await assertSucceeds(submitBatch.commit());
    await assertFails(setDoc(timesheetRef, { ...submitted, totalAmount: 900 }));

    const rejected = {
      ...submitted,
      approvalStatus: 'rejected',
      reviewedAt: new Date(),
      reviewedBy: 'manager-1',
      reviewNote: 'Please correct the recorded hours.',
      revisionNumber: 3
    };
    const rejectBatch = writeBatch(managerDb);
    rejectBatch.set(doc(managerDb, 'employees', 'emp-1', 'timesheets', sheetId), rejected);
    rejectBatch.set(doc(managerDb, 'timesheet_audit', `${sheetId}_3`),
      auditEvent('emp-1', sheetId, 'rejected', rejected, 3, submitted, 'manager-1'));
    await assertSucceeds(rejectBatch.commit());

    const updated = {
      ...rejected,
      totalAmount: 900,
      savedAt: new Date(),
      revisionNumber: 4
    };
    const updateBatch = writeBatch(employeeDb);
    updateBatch.set(timesheetRef, updated);
    updateBatch.set(doc(employeeDb, 'timesheet_audit', `${sheetId}_4`),
      auditEvent('emp-1', sheetId, 'updated', updated, 4, rejected));
    await assertSucceeds(updateBatch.commit());
  });

  test('manager can approve a submitted timesheet but cannot change payroll data', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    await seedUser('manager-1', 'manager', 'team-a');

    const employeeDb = testEnv.authenticatedContext('emp-1').firestore();
    const managerDb = testEnv.authenticatedContext('manager-1').firestore();
    const sheetId = '2026-03-01_2026-03-15';
    const employeeRef = doc(employeeDb, 'employees', 'emp-1', 'timesheets', sheetId);
    const managerRef = doc(managerDb, 'employees', 'emp-1', 'timesheets', sheetId);
    const draft = validTimesheet();
    await createDraft(employeeDb, sheetId, draft);

    const submitted = {
      ...draft,
      approvalStatus: 'submitted',
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: '',
      revisionNumber: 2
    };
    const submitBatch = writeBatch(employeeDb);
    submitBatch.set(employeeRef, submitted);
    submitBatch.set(doc(employeeDb, 'timesheet_audit', `${sheetId}_2`),
      auditEvent('emp-1', sheetId, 'submitted', submitted, 2, draft));
    await submitBatch.commit();

    const approved = {
      ...submitted,
      approvalStatus: 'approved',
      reviewedAt: new Date(),
      reviewedBy: 'manager-1',
      revisionNumber: 3
    };
    const approveBatch = writeBatch(managerDb);
    approveBatch.set(managerRef, approved);
    approveBatch.set(doc(managerDb, 'timesheet_audit', `${sheetId}_3`),
      auditEvent('emp-1', sheetId, 'approved', approved, 3, submitted, 'manager-1'));
    await assertSucceeds(approveBatch.commit());
    await assertFails(setDoc(managerRef, { ...approved, totalAmount: 1, revisionNumber: 4 }));
  });

  test('timesheet audit events are immutable and can be created with deletion', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const employeeDb = testEnv.authenticatedContext('emp-1').firestore();
    const sheetId = '2026-03-01_2026-03-15';
    const timesheetRef = doc(employeeDb, 'employees', 'emp-1', 'timesheets', sheetId);
    const auditRef = doc(employeeDb, 'timesheet_audit', `${sheetId}_2`);
    const record = validTimesheet();
    await createDraft(employeeDb, sheetId, record);

    const batch = writeBatch(employeeDb);
    batch.set(auditRef, auditEvent('emp-1', sheetId, 'deleted', record, 2, record));
    batch.delete(timesheetRef);
    await assertSucceeds(batch.commit());

    await assertFails(setDoc(auditRef, { note: 'tampered' }, { merge: true }));
    expect((await getDoc(auditRef)).exists()).toBe(true);
    expect((await getDoc(timesheetRef)).exists()).toBe(false);
  });

  test('employee cannot create timesheet with uid mismatch in own path', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1', 'timesheets', '2026-03-01_2026-03-31'), {
      uid: 'emp-2',
      empName: 'Employee One',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      dailyRate: 800,
      otMultiplier: 1.25,
      timesheetData: [],
      totalAmount: 0,
      savedAt: new Date()
    }));
  });

  test('employee cannot create timesheet with invalid date format', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1', 'timesheets', 'invalid'), {
      uid: 'emp-1',
      empName: 'Employee One',
      startDate: '03-01-2026',
      endDate: '2026-03-31',
      dailyRate: 800,
      otMultiplier: 1.25,
      timesheetData: [],
      totalAmount: 0,
      savedAt: new Date()
    }));
  });

  test('employee cannot elevate own role in employees document', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));
  });

  test('employee cannot save manager/admin title in position', async () => {
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1'), {
      position: 'Manager'
    }, { merge: true }));
  });

  test('admin can assign manager role in employees document', async () => {
    await seedUser('admin-1', 'admin', 'hq');
    await seedUser('emp-1', 'employee', 'team-a');

    const db = testEnv.authenticatedContext('admin-1').firestore();

    await assertSucceeds(setDoc(doc(db, 'employees', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));
  });

  test('employee cannot unset hasTimesheets flag once true', async () => {
    await seedUser('emp-1', 'employee', 'team-a', true);

    const db = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1'), {
      hasTimesheets: false
    }, { merge: true }));
  });

  test('admin cannot assign manager role when user has timesheets flag', async () => {
    await seedUser('admin-1', 'admin', 'hq');
    await seedUser('emp-1', 'employee', 'team-a', true);

    const db = testEnv.authenticatedContext('admin-1').firestore();

    await assertFails(setDoc(doc(db, 'employees', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));

    await assertFails(setDoc(doc(db, 'users', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));
  });

  test('admin can assign manager role when user has no timesheets flag', async () => {
    await seedUser('admin-1', 'admin', 'hq');
    await seedUser('emp-1', 'employee', 'team-a', false);

    const db = testEnv.authenticatedContext('admin-1').firestore();

    await assertSucceeds(setDoc(doc(db, 'employees', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));

    await assertSucceeds(setDoc(doc(db, 'users', 'emp-1'), {
      role: 'manager'
    }, { merge: true }));
  });

  test('employee cannot delete submitted or approved timesheets', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    await seedUser('manager-1', 'manager', 'team-a');

    const employeeDb = testEnv.authenticatedContext('emp-1').firestore();
    const managerDb = testEnv.authenticatedContext('manager-1').firestore();
    const sheetId = '2026-04-01_2026-04-15';
    const timesheetRef = doc(employeeDb, 'employees', 'emp-1', 'timesheets', sheetId);
    const draft = validTimesheet();
    await createDraft(employeeDb, sheetId, draft);

    const submitted = {
      ...draft,
      approvalStatus: 'submitted',
      submittedAt: new Date(),
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: '',
      revisionNumber: 2
    };
    const submitBatch = writeBatch(employeeDb);
    submitBatch.set(timesheetRef, submitted);
    submitBatch.set(
      doc(employeeDb, 'timesheet_audit', `${sheetId}_2`),
      auditEvent('emp-1', sheetId, 'submitted', submitted, 2, draft)
    );
    await assertSucceeds(submitBatch.commit());

    const deleteSubmittedBatch = writeBatch(employeeDb);
    deleteSubmittedBatch.set(
      doc(employeeDb, 'timesheet_audit', `${sheetId}_3`),
      auditEvent('emp-1', sheetId, 'deleted', submitted, 3, submitted)
    );
    deleteSubmittedBatch.delete(timesheetRef);
    await assertFails(deleteSubmittedBatch.commit());

    const approved = {
      ...submitted,
      approvalStatus: 'approved',
      reviewedAt: new Date(),
      reviewedBy: 'manager-1',
      revisionNumber: 3
    };
    const approveBatch = writeBatch(managerDb);
    approveBatch.set(doc(managerDb, 'employees', 'emp-1', 'timesheets', sheetId), approved);
    approveBatch.set(
      doc(managerDb, 'timesheet_audit', `${sheetId}_3`),
      auditEvent('emp-1', sheetId, 'approved', approved, 3, submitted, 'manager-1')
    );
    await assertSucceeds(approveBatch.commit());

    const deleteApprovedBatch = writeBatch(employeeDb);
    deleteApprovedBatch.set(
      doc(employeeDb, 'timesheet_audit', `${sheetId}_4`),
      auditEvent('emp-1', sheetId, 'deleted', approved, 4, approved)
    );
    deleteApprovedBatch.delete(timesheetRef);
    await assertFails(deleteApprovedBatch.commit());
  });

  test('employee cannot tamper with dailyRate or delete daily logs', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    const empDb = testEnv.authenticatedContext('emp-1').firestore();

    await assertFails(setDoc(doc(empDb, 'employees', 'emp-1'), {
      dailyRate: 99999
    }, { merge: true }));

    await assertSucceeds(setDoc(doc(empDb, 'employees', 'emp-1'), {
      position: 'Administrative Assistant'
    }, { merge: true }));

    await assertSucceeds(setDoc(doc(empDb, 'daily_logs', 'log-lock-1'), {
      uid: 'emp-1',
      userId: 'emp-1',
      date: '2026-04-02',
      timeIn: '08:00',
      timeOut: '17:00',
      note: ''
    }));
    await assertFails(deleteDoc(doc(empDb, 'daily_logs', 'log-lock-1')));
  });

  test('manager cannot read daily logs from employees on another team', async () => {
    await seedUser('manager-a', 'manager', 'team-a');
    await seedUser('emp-b', 'employee', 'team-b');

    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'daily_logs', 'log-b'), {
        uid: 'emp-b',
        userId: 'emp-b',
        date: '2026-04-02',
        timeIn: '08:00',
        timeOut: '17:00',
        note: ''
      });
    });

    const mgrDb = testEnv.authenticatedContext('manager-a').firestore();
    await assertFails(getDoc(doc(mgrDb, 'daily_logs', 'log-b')));
  });

  test('admin can view member calendar logs read-only but cannot read timesheets or history',
    async () => {
      await seedUser('admin-1', 'admin', 'hq');
      await seedUser('emp-1', 'employee', 'team-a');

      const empDb = testEnv.authenticatedContext('emp-1').firestore();
      const sheetId = '2026-06-01_2026-06-15';
      await createDraft(empDb, sheetId, validTimesheet('emp-1'));

      await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'daily_logs', 'log-emp-1'), {
          uid: 'emp-1',
          userId: 'emp-1',
          date: '2026-06-02',
          timeIn: '08:00',
          timeOut: '17:00',
          note: ''
        });
        await setDoc(doc(db, 'monthly_records', 'emp-1_2026-06'), {
          uid: 'emp-1',
          userId: 'emp-1',
          month: '06',
          year: 2026,
          monthKey: '2026-06',
          totalHours: 80,
          daysWorked: 10
        });
      });

      const adminDb = testEnv.authenticatedContext('admin-1').firestore();
      // Admin CAN view member attendance calendar (read-only)
      await assertSucceeds(getDoc(doc(adminDb, 'daily_logs', 'log-emp-1')));
      // Admin CANNOT modify/delete member calendar logs or read saved timesheets/history/salary
      await assertFails(setDoc(doc(adminDb, 'daily_logs', 'log-emp-1'), { note: 'tamper' }, {
        merge: true
      }));
      await assertFails(getDoc(doc(adminDb, 'employees', 'emp-1', 'timesheets', sheetId)));
      await assertFails(getDoc(doc(adminDb, 'timesheet_audit', `${sheetId}_1`)));
      await assertFails(getDoc(doc(adminDb, 'monthly_records', 'emp-1_2026-06')));
    }
  );

  test('admin can manage payroll_calendar while employees can only read it', async () => {
    await seedUser('admin-1', 'admin', 'hq');
    await seedUser('emp-1', 'employee', 'team-a');

    const adminDb = testEnv.authenticatedContext('admin-1').firestore();
    const empDb = testEnv.authenticatedContext('emp-1').firestore();
    const payload = {
      date: '2026-06-12',
      dayType: 'regular_holiday',
      label: 'Independence Day',
      workedMultiplier: 2.0,
      unworkedMultiplier: 1.0,
      otMultiplier: 1.3,
      requiresPreHolidayAttendance: true,
      notes: 'Proclamation',
      updatedBy: 'admin-1',
      updatedAt: new Date()
    };

    await assertSucceeds(setDoc(doc(adminDb, 'payroll_calendar', '2026-06-12'), payload));
    await assertSucceeds(getDoc(doc(empDb, 'payroll_calendar', '2026-06-12')));
    await assertFails(setDoc(doc(empDb, 'payroll_calendar', '2026-06-13'), {
      ...payload,
      date: '2026-06-13',
      updatedBy: 'emp-1'
    }));
    await assertSucceeds(deleteDoc(doc(adminDb, 'payroll_calendar', '2026-06-12')));
  });

  test('password_reset_audit allows admin metadata writes and forbids secret links', async () => {
    await seedUser('admin-1', 'admin', 'hq');
    await seedUser('emp-1', 'employee', 'team-a');

    const adminDb = testEnv.authenticatedContext('admin-1').firestore();
    const empDb = testEnv.authenticatedContext('emp-1').firestore();

    await assertSucceeds(setDoc(doc(adminDb, 'password_reset_audit', 'evt-1'), {
      targetUid: 'emp-1',
      targetEmail: 'emp@example.com',
      targetName: 'Employee One',
      deliveryMethod: 'reset_email',
      actorUid: 'admin-1',
      createdAt: new Date()
    }));

    // Must reject storing raw secret resetLink field
    await assertFails(setDoc(doc(adminDb, 'password_reset_audit', 'evt-bad'), {
      targetUid: 'emp-1',
      targetEmail: 'emp@example.com',
      deliveryMethod: 'generated_link',
      resetLink: 'https://secret.example/oob',
      actorUid: 'admin-1',
      createdAt: new Date()
    }));

    // Non-admin cannot read or write reset audits
    await assertFails(getDoc(doc(empDb, 'password_reset_audit', 'evt-1')));
  });

  test('employee can save typed leave, absent, and cleared calendar entries in daily_logs',
    async () => {
      await seedUser('emp-1', 'employee', 'team-a');
      const empDb = testEnv.authenticatedContext('emp-1').firestore();

      await assertSucceeds(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-06-03'), {
        uid: 'emp-1',
        userId: 'emp-1',
        date: '2026-06-03',
        entryType: 'leave',
        leaveType: 'Sick Leave',
        timeIn: null,
        timeOut: null,
        note: 'Medical checkup'
      }));

      await assertSucceeds(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-06-04'), {
        uid: 'emp-1',
        userId: 'emp-1',
        date: '2026-06-04',
        entryType: 'absent',
        leaveType: null,
        timeIn: null,
        timeOut: null,
        note: 'Personal errand'
      }));

      // Invalid leaveType must be rejected
      await assertFails(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-06-05'), {
        uid: 'emp-1',
        userId: 'emp-1',
        date: '2026-06-05',
        entryType: 'leave',
        leaveType: 'Fake Unlimited Leave',
        timeIn: null,
        timeOut: null
      }));

      // Clearing entry via entryType: 'none' succeeds without deleting history doc
      await assertSucceeds(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-06-04'), {
        uid: 'emp-1',
        userId: 'emp-1',
        date: '2026-06-04',
        entryType: 'none',
        leaveType: null,
        timeIn: null,
        timeOut: null,
        note: ''
      }));
    }
  );

  test('employee can save valid base64 profile photo and bio but not svg or javascript URL',
    async () => {
      await seedUser('emp-1', 'employee', 'team-a');
      const empDb = testEnv.authenticatedContext('emp-1').firestore();

      await assertSucceeds(setDoc(doc(empDb, 'employees', 'emp-1'), {
        photoURL: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        bio: 'Litigation Associate focusing on civil cases.'
      }, { merge: true }));

      await assertFails(setDoc(doc(empDb, 'employees', 'emp-1'), {
        photoURL: 'data:image/svg+xml;base64,PHN2Zz4='
      }, { merge: true }));

      await assertFails(setDoc(doc(empDb, 'employees', 'emp-1'), {
        photoURL: 'javascript:alert(1)'
      }, { merge: true }));
    }
  );

  test('employee can save valid workMode tags and invalid workMode is rejected', async () => {
    await seedUser('emp-1', 'employee', 'team-a');
    const empDb = testEnv.authenticatedContext('emp-1').firestore();

    await assertSucceeds(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-07-01'), {
      uid: 'emp-1',
      userId: 'emp-1',
      date: '2026-07-01',
      entryType: 'work',
      timeIn: '08:00',
      timeOut: '17:00',
      workMode: 'court_field',
      note: 'RTC Hearing'
    }));

    await assertFails(setDoc(doc(empDb, 'daily_logs', 'emp-1_2026-07-02'), {
      uid: 'emp-1',
      userId: 'emp-1',
      date: '2026-07-02',
      entryType: 'work',
      timeIn: '08:00',
      timeOut: '17:00',
      workMode: 'beach_resort',
      note: ''
    }));
  });
});

describe('Firestore Security Rules (local Jest)', () => {
  test('skips rules tests when emulator host is not configured', () => {
    if (!hasEmulator) {
      expect(process.env.FIRESTORE_EMULATOR_HOST).toBeUndefined();
      return;
    }

    expect(hasEmulator).toBe(true);
  });

  test('firestore.rules enforces validWorkMode and Admin daily_logs read-only separation', () => {
    const rulesSrc = fs.readFileSync('firestore.rules', 'utf8');
    expect(rulesSrc).toContain('function validWorkMode(value)');
    expect(rulesSrc).toContain("'office', 'court_field', 'wfh'");
    expect(rulesSrc).toContain('allow read: if isAdmin()');
  });
});
