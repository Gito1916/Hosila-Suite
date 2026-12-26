import React from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
type ButtonSize = 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  fullWidth = false,
  className = '',
  disabled,
  children,
  ...rest
}) => {
  const heightCls = size === 'lg' ? 'h-16 text-[17px] font-semibold px-6' : 'h-12 text-[15px] font-medium px-4';
  const widthCls = fullWidth ? 'w-full' : '';

  let styleCls = '';
  if (disabled) {
    styleCls = 'bg-fill text-ink-3 border border-transparent cursor-not-allowed';
  } else if (variant === 'primary') {
    styleCls = 'bg-accent text-on-accent border border-transparent hover:brightness-95 cursor-pointer';
  } else if (variant === 'danger') {
    styleCls = 'bg-danger text-canvas border border-transparent hover:brightness-95 cursor-pointer';
  } else if (variant === 'ghost') {
    styleCls = 'bg-transparent text-ink border border-transparent hover:bg-fill cursor-pointer';
  } else {
    styleCls = 'bg-canvas text-ink border border-hairline hover:bg-fill cursor-pointer';
  }

  return (
    <button
      type="button"
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-2 rounded-[10px] press-feedback whitespace-nowrap ${heightCls} ${widthCls} ${styleCls} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
};
