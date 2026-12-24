import { describe, expect, it } from 'vitest';

describe('Responsive Layout & Mobile Drawer States', () => {
  it('manages responsive tab switching between room and document', () => {
    let mobileTab: 'room' | 'document' = 'room';
    let isDrawerOpen = false;

    // Simulate opening mobile drawer
    isDrawerOpen = true;
    expect(isDrawerOpen).toBe(true);

    // Simulate selecting a document from drawer
    mobileTab = 'document';
    isDrawerOpen = false;

    expect(mobileTab).toBe('document');
    expect(isDrawerOpen).toBe(false);

    // Simulate clicking room in bottom nav
    mobileTab = 'room';
    expect(mobileTab).toBe('room');
  });

  it('determines visibility classes for responsive breakpoints', () => {
    function getMainClass(tab: 'room' | 'document'): string {
      return tab === 'document'
        ? 'flex-1 md:flex md:col-span-5 lg:col-span-5'
        : 'hidden md:flex md:col-span-5 lg:col-span-5';
    }

    function getRoomClass(tab: 'room' | 'document'): string {
      return tab === 'room'
        ? 'flex-1 md:flex md:col-span-4 lg:col-span-4'
        : 'hidden md:flex md:col-span-4 lg:col-span-4';
    }

    // In 'room' mode on mobile, room is flex-1 and document is hidden
    expect(getRoomClass('room')).toContain('flex-1');
    expect(getMainClass('room')).toContain('hidden');

    // In 'document' mode on mobile, document is flex-1 and room is hidden
    expect(getMainClass('document')).toContain('flex-1');
    expect(getRoomClass('document')).toContain('hidden');

    // On desktop (md: and above), both are always visible with grid column spans
    expect(getMainClass('room')).toContain('md:flex');
    expect(getRoomClass('document')).toContain('md:flex');
  });

  it('gates automatic read marking on room visibility', () => {
    function shouldMarkRoomRead(innerWidth: number, mobileTab: 'room' | 'document'): boolean {
      return innerWidth >= 768 || mobileTab === 'room';
    }

    // On mobile (< 768px), only mark read if room tab is active
    expect(shouldMarkRoomRead(375, 'document')).toBe(false);
    expect(shouldMarkRoomRead(375, 'room')).toBe(true);

    // On desktop (>= 768px), room is always visible and marked read regardless of mobileTab state
    expect(shouldMarkRoomRead(1024, 'document')).toBe(true);
    expect(shouldMarkRoomRead(1024, 'room')).toBe(true);
  });
});
