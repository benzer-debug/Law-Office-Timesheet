/**
 * RBAC module tests (Separation of Duties: Admin cannot view timesheet data)
 */

import {
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  canAccessUserData,
  canAccessTimesheetData
} from '../rbac.js';

describe('RBAC Module', () => {
  describe('ROLES', () => {
    test('should define all roles', () => {
      expect(ROLES.ADMIN).toBe('admin');
      expect(ROLES.MANAGER).toBe('manager');
      expect(ROLES.EMPLOYEE).toBe('employee');
    });
  });

  describe('ROLE_PERMISSIONS', () => {
    test('should have permissions for all roles', () => {
      expect(ROLE_PERMISSIONS.admin).toBeDefined();
      expect(ROLE_PERMISSIONS.manager).toBeDefined();
      expect(ROLE_PERMISSIONS.employee).toBeDefined();
    });

    test('admin should manage accounts, calendar, member calendars, and resets without timesheets',
      () => {
        const adminPerms = ROLE_PERMISSIONS.admin;
        expect(adminPerms).toContain('manage_users');
        expect(adminPerms).toContain('manage_roles');
        expect(adminPerms).toContain('manage_calendar');
        expect(adminPerms).toContain('view_member_calendars');
        expect(adminPerms).toContain('generate_password_reset');
        expect(adminPerms).not.toContain('view_timesheets');
        expect(adminPerms).not.toContain('view_all');
      }
    );

    test('manager should review and view team timesheets', () => {
      const mgrPerms = ROLE_PERMISSIONS.manager;
      expect(mgrPerms).toContain('view_team');
      expect(mgrPerms).toContain('view_timesheets');
      expect(mgrPerms).toContain('review_timesheets');
      expect(mgrPerms).not.toContain('manage_calendar');
      expect(mgrPerms).not.toContain('generate_password_reset');
    });

    test('employee should have limited own-record permissions', () => {
      const empPerms = ROLE_PERMISSIONS.employee;
      expect(empPerms).toContain('view_own');
      expect(empPerms).toContain('edit_own');
      expect(empPerms).toContain('view_own_timesheets');
      expect(empPerms).not.toContain('manage_users');
    });
  });

  describe('hasPermission', () => {
    test('admin should have account, calendar, and password reset permissions only', () => {
      expect(hasPermission('admin', 'manage_users')).toBe(true);
      expect(hasPermission('admin', 'manage_calendar')).toBe(true);
      expect(hasPermission('admin', 'generate_password_reset')).toBe(true);
      expect(hasPermission('admin', 'view_timesheets')).toBe(false);
    });

    test('employee should not have admin permissions', () => {
      expect(hasPermission('employee', 'manage_users')).toBe(false);
      expect(hasPermission('employee', 'manage_calendar')).toBe(false);
    });

    test('manager should have team permissions', () => {
      expect(hasPermission('manager', 'view_team')).toBe(true);
      expect(hasPermission('manager', 'edit_team')).toBe(true);
      expect(hasPermission('manager', 'view_timesheets')).toBe(true);
    });

    test('unknown role should have no permissions', () => {
      expect(hasPermission('unknown', 'any_permission')).toBe(false);
    });
  });

  describe('canAccessUserData (directory profiles)', () => {
    test('admin should access directory profile data', () => {
      const result = canAccessUserData('admin', 'user-2', 'user-1', 'team-a', 'team-b');
      expect(result).toBe(true);
    });

    test('user should access own data', () => {
      const result = canAccessUserData('employee', 'user-1', 'user-1', 'team-a', 'team-a');
      expect(result).toBe(true);
    });

    test('employee should not access other employee data', () => {
      const result = canAccessUserData('employee', 'user-2', 'user-1', 'team-a', 'team-a');
      expect(result).toBe(false);
    });

    test('manager should access team member data', () => {
      const result = canAccessUserData('manager', 'user-2', 'user-1', 'team-a', 'team-a');
      expect(result).toBe(true);
    });

    test('manager should not access data from other teams', () => {
      const result = canAccessUserData('manager', 'user-2', 'user-1', 'team-b', 'team-a');
      expect(result).toBe(false);
    });

    test('manager should not access data without team assignment', () => {
      const result = canAccessUserData('manager', 'user-2', 'user-1', null, null);
      expect(result).toBe(false);
    });
  });

  describe('canAccessTimesheetData (strict Admin privacy)', () => {
    test('admin is strictly blocked from reading any user timesheet data', () => {
      expect(canAccessTimesheetData('admin', 'user-2', 'admin-1', 'team-a', 'hq')).toBe(false);
      expect(canAccessTimesheetData('admin', 'admin-1', 'admin-1', 'hq', 'hq')).toBe(false);
    });

    test('employee can access own timesheets but not others', () => {
      expect(canAccessTimesheetData('employee', 'user-1', 'user-1', 'team-a', 'team-a')).toBe(true);
      expect(canAccessTimesheetData('employee', 'user-2', 'user-1', 'team-a', 'team-a')).toBe(
        false
      );
    });

    test('manager can access team member timesheets only', () => {
      expect(canAccessTimesheetData('manager', 'user-2', 'mgr-1', 'team-a', 'team-a')).toBe(true);
      expect(canAccessTimesheetData('manager', 'user-2', 'mgr-1', 'team-b', 'team-a')).toBe(false);
    });
  });
});
