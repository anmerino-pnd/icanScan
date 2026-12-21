import React from 'react';
import { AlertTriangle, RefreshCcw } from 'lucide-react';

/**
 * Crash-isolation boundary so an unexpected render error in any view never turns
 * the desktop application into a blank white screen.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMsg: error?.message || 'Error inesperado de renderizado en la vista.'
    };
  }

  componentDidCatch(error, info) {
    console.error('[ErrorBoundary] Caught view exception:', error, info);
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMsg: '' });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '32px',
            background: 'var(--bg-paper)'
          }}
        >
          <div
            className="postit-card"
            style={{
              maxWidth: '520px',
              padding: '28px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px'
            }}
          >
            <AlertTriangle size={42} color="var(--accent-red)" />
            <h3 style={{ fontFamily: 'Kalam, cursive', fontSize: '1.5rem', margin: 0 }}>
              {this.props.fallbackTitle || 'Esta vista encontró un exceso de memoria o error'}
            </h3>
            <p style={{ fontFamily: 'Patrick Hand, cursive', fontSize: '1.08rem', margin: 0, color: 'var(--text-secondary)' }}>
              {this.state.errorMsg}
            </p>
            <button
              type="button"
              onClick={this.handleReset}
              className="btn btn-primary"
              style={{ marginTop: '8px', background: 'var(--accent-blue)', color: '#ffffff', padding: '10px 22px' }}
            >
              <RefreshCcw size={17} />
              <span>{this.props.resetLabel || 'Restaurar Vista'}</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
