import { useState, useRef, useEffect } from 'react';

const QUICK_SUGGESTIONS = [
  'O que você indica para ouvir música?',
  'Tem algo para quem trabalha com notebook?',
  'Opções de presente até R$ 150',
];

const INITIAL_WELCOME = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Olá! Sou o assistente virtual da Super Store. Posso ajudar você a encontrar produtos do nosso catálogo por uso, categoria ou faixa de preço.',
  products: [],
  isWelcome: true,
};

const formatBRL = (value) =>
  new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number(value) || 0);

const renderFormattedMessage = (text) => {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
};

function ChatWidget({ apiUrl, onAddToCart, onViewProduct }) {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([INITIAL_WELCOME]);
  const [inputValue, setInputValue] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const msgCounterRef = useRef(1);

  const createMessageId = (prefix) => {
    msgCounterRef.current += 1;
    return `${prefix}-${msgCounterRef.current}`;
  };

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      inputRef.current?.focus();
    }
  }, [isOpen, messages, isTyping]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const sendMessage = async (rawText) => {
    const text = rawText.trim();
    if (!text || isTyping) return;

    const historyToSend = messages
      .filter((msg) => !msg.isWelcome && !msg.isError)
      .slice(-6)
      .map((msg) => ({
        role: msg.role,
        content: msg.content,
      }));

    const userMsg = {
      id: createMessageId('user'),
      role: 'user',
      content: text,
      products: [],
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputValue('');
    setIsTyping(true);

    try {
      const response = await fetch(`${apiUrl}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: historyToSend,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: createMessageId('assistant'),
          role: 'assistant',
          content: data.reply || 'Não foi possível gerar uma resposta agora.',
          products: Array.isArray(data.products) ? data.products : [],
        },
      ]);
    } catch (err) {
      console.error('Erro ao consultar assistente IA:', err);
      setMessages((prev) => [
        ...prev,
        {
          id: createMessageId('error'),
          role: 'assistant',
          content:
            'Desculpe, o assistente está temporariamente indisponível. Você pode continuar navegando pelo catálogo ou tentar novamente em instantes.',
          products: [],
          isError: true,
        },
      ]);
    } finally {
      setIsTyping(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    sendMessage(inputValue);
  };

  const handleResetChat = () => {
    if (isTyping) return;
    setMessages([INITIAL_WELCOME]);
  };

  return (
    <div className="chat-widget-root">
      {isOpen && (
        <section
          className="chat-panel"
          role="dialog"
          aria-label="Assistente IA da Super Store"
        >
          <header className="chat-panel-header">
            <div className="chat-panel-title">
              <span className="chat-avatar" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z" />
                  <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
                </svg>
              </span>
              <div>
                <h3>Assistente Super Store</h3>
                <span className="chat-status-line">
                  <span className="chat-online-dot" aria-hidden="true" />
                  RAG • Catálogo real em tempo real
                </span>
              </div>
            </div>

            <div className="chat-header-actions">
              {messages.length > 1 && (
                <button
                  type="button"
                  className="chat-icon-btn"
                  onClick={handleResetChat}
                  title="Limpar conversa"
                  aria-label="Limpar conversa"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="1 4 1 10 7 10" />
                    <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                  </svg>
                </button>
              )}
              <button
                type="button"
                className="chat-icon-btn"
                onClick={() => setIsOpen(false)}
                title="Fechar assistente"
                aria-label="Fechar assistente"
              >
                &times;
              </button>
            </div>
          </header>

          <div className="chat-messages">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`chat-bubble-wrap ${msg.role === 'user' ? 'is-user' : 'is-assistant'}`}
              >
                <div className={`chat-bubble ${msg.isError ? 'is-error' : ''}`}>
                  <p>
                    {msg.role === 'assistant'
                      ? renderFormattedMessage(msg.content)
                      : msg.content}
                  </p>
                </div>

                {msg.products && msg.products.length > 0 && (
                  <div className="chat-product-list">
                    {msg.products.map((product) => (
                      <div key={product.id} className="chat-product-card">
                        <img src={product.image} alt={product.name} className="chat-product-thumb" />
                        <div className="chat-product-info">
                          <span className="chat-product-cat">{product.category}</span>
                          <strong>{product.name}</strong>
                          <span className="chat-product-price tabular-nums">
                            {formatBRL(product.price)}
                          </span>
                        </div>
                        <div className="chat-product-actions">
                          <button
                            type="button"
                            className="chat-mini-btn outline"
                            onClick={() => {
                              onViewProduct(product.id);
                              if (window.innerWidth <= 680) setIsOpen(false);
                            }}
                          >
                            Ver
                          </button>
                          <button
                            type="button"
                            className="chat-mini-btn solid"
                            onClick={() => onAddToCart(product)}
                          >
                            + Sacola
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {messages.length === 1 && !isTyping && (
              <div className="chat-suggestions">
                <span className="chat-suggestions-label">Sugestões rápidas</span>
                <div className="chat-suggestions-list">
                  {QUICK_SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="chat-suggestion-chip"
                      onClick={() => sendMessage(suggestion)}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isTyping && (
              <div className="chat-bubble-wrap is-assistant" role="status" aria-live="polite">
                <div className="chat-bubble chat-typing-bubble">
                  <span className="typing-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>Digitando...</span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          <form className="chat-input-bar" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="chat-input"
              placeholder="Pergunte sobre produtos da loja..."
              aria-label="Mensagem para o assistente IA"
              maxLength={500}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              disabled={isTyping}
            />
            <button
              type="submit"
              className="chat-send-btn"
              disabled={isTyping || !inputValue.trim()}
              aria-label="Enviar mensagem"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="22" y1="2" x2="11" y2="13" />
                <polygon points="22 2 15 22 11 13 2 9 22 2" />
              </svg>
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className={`chat-launcher-btn ${isOpen ? 'is-open' : ''}`}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Fechar Assistente IA' : 'Abrir Assistente IA'}
      >
        {isOpen ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        )}
        <span>Assistente IA</span>
      </button>
    </div>
  );
}

export default ChatWidget;
