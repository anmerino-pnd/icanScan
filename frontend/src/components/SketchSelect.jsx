import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check } from 'lucide-react';

export default function SketchSelect({ value, onChange, options = [], style, className = '', minWidth }) {
  const [isOpen, setIsOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState({});
  const containerRef = useRef(null);
  const menuRef = useRef(null);

  const selectedOption = options.find((o) => String(o.value) === String(value)) || options[0];

  const computeMenuPosition = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 245 && rect.top > 245;
    setMenuStyle({
      left: `${Math.max(8, rect.left)}px`,
      width: `${rect.width}px`,
      top: openUpward ? 'auto' : `${rect.bottom + 6}px`,
      bottom: openUpward ? `${window.innerHeight - rect.top + 6}px` : 'auto'
    });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    computeMenuPosition();
    const handleClickOutside = (e) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target) &&
        menuRef.current &&
        !menuRef.current.contains(e.target)
      ) {
        setIsOpen(false);
      }
    };
    const handleViewportChange = (e) => {
      // Allow scrolling inside the dropdown list itself without closing or jumping
      if (menuRef.current && e?.target && menuRef.current.contains(e.target)) return;
      computeMenuPosition();
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('resize', computeMenuPosition);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('resize', computeMenuPosition);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [isOpen, computeMenuPosition]);

  const handleToggle = () => {
    if (!isOpen) computeMenuPosition();
    setIsOpen((prev) => !prev);
  };

  return (
    <div
      ref={containerRef}
      className={`sketch-select-container ${className}`}
      style={{ position: 'relative', width: style?.width || '100%', minWidth: minWidth || style?.minWidth || 'auto', ...style }}
    >
      <button
        type="button"
        onClick={handleToggle}
        className="sketch-select-box"
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: '8px' }}>
          {selectedOption?.label || selectedOption?.name || value}
        </span>
        <ChevronDown
          size={18}
          style={{
            transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 0.15s ease',
            flexShrink: 0
          }}
        />
      </button>

      {isOpen &&
        createPortal(
          <div ref={menuRef} className="sketch-select-dropdown" style={menuStyle}>
            {options.map((opt) => {
              const isSelected = String(opt.value) === String(value);
              return (
                <div
                  key={opt.value}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    onChange(opt.value);
                    setIsOpen(false);
                  }}
                  className={`sketch-select-option ${isSelected ? 'active' : ''}`}
                >
                  <span>{opt.label || opt.name}</span>
                  {isSelected && <Check size={16} color="var(--accent-red)" />}
                </div>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
