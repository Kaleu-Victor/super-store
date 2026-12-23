import { useState, useEffect, useMemo, useRef } from 'react';
import arquiteturaImg from './assets/arquitetura.png';
import { buildCatalogJsonLd, serializeJsonLd } from './geoSchema';
import ChatWidget from './components/ChatWidget';
import './App.css';

const formatBRL = (value) =>
  new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number(value) || 0);

const CATEGORIES = ['Todos', 'Eletrônicos', 'Calçados', 'Acessórios', 'Casa'];
const CART_STORAGE_KEY = 'superstore_cart_v1';
const ORDER_POLL_INTERVAL_MS = 2000;
const ORDER_POLL_MAX_ATTEMPTS = 10;
const SEARCH_DEBOUNCE_MS = 400;
const SEMANTIC_MIN_SCORE = 0.18;

const loadStoredCart = () => {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        Number.isInteger(Number(item.id)) &&
        Number.isFinite(Number(item.price)) &&
        Number.isInteger(item.quantity) &&
        item.quantity > 0
    );
  } catch {
    return [];
  }
};

function App() {
  const [products, setProducts] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [semanticResults, setSemanticResults] = useState(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchMode, setSearchMode] = useState('local');
  const [selectedCategory, setSelectedCategory] = useState('Todos');
  const [sortBy, setSortBy] = useState('featured');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState([]);
  const [cart, setCart] = useState(loadStoredCart);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isDiagramZoomed, setIsDiagramZoomed] = useState(false);
  const [quickViewProduct, setQuickViewProduct] = useState(null);
  const [checkoutStep, setCheckoutStep] = useState('cart');
  const [formData, setFormData] = useState({ name: '', address: '', payment: 'Cartão de Crédito' });
  const [lastOrderJson, setLastOrderJson] = useState(null);
  const [trackedOrderId, setTrackedOrderId] = useState(null);
  const [orderPollState, setOrderPollState] = useState('idle');
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [currentView, setCurrentView] = useState('store');

  // UI & motion states
  const [isScrolled, setIsScrolled] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [cartBump, setCartBump] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const searchAbortRef = useRef(null);
  const searchDebounceRef = useRef(null);

  const API_URL = 'https://miqoysq99k.execute-api.us-east-2.amazonaws.com';

  useEffect(() => {
    fetch(`${API_URL}/products`)
      .then((res) => res.json())
      .then((data) => {
        setProducts(data);
        setLoading(false);
      })
      .catch((err) => {
        console.error('Erro ao carregar produtos:', err);
        setLoading(false);
      });
  }, []);

  // Sincronização leve do JSON-LD e navegação direta por âncora (#produto-{id})
  useEffect(() => {
    if (!Array.isArray(products) || products.length === 0) return;

    const jsonLdPayload = serializeJsonLd(buildCatalogJsonLd(products));
    let scriptEl = document.getElementById('geo-catalog-jsonld');
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.id = 'geo-catalog-jsonld';
      scriptEl.type = 'application/ld+json';
      document.head.appendChild(scriptEl);
    }
    scriptEl.textContent = jsonLdPayload;

    if (window.location.hash && window.location.hash.startsWith('#produto-')) {
      const targetId = window.location.hash.slice(1);
      requestAnimationFrame(() => {
        const el = document.getElementById(targetId);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [products]);

  // Persistência do carrinho no localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch (err) {
      console.error('Erro ao salvar carrinho no localStorage:', err);
    }
  }, [cart]);

  // Polling de status do pedido em GET /orders/{id} até sair de PENDENTE
  useEffect(() => {
    if (!trackedOrderId || orderPollState !== 'polling') return undefined;

    let cancelled = false;
    let timerId = null;
    let attempts = 0;

    const pollOrderStatus = async () => {
      attempts += 1;
      try {
        const res = await fetch(`${API_URL}/orders/${encodeURIComponent(trackedOrderId)}`);
        if (res.ok) {
          const orderData = await res.json();
          if (cancelled) return;
          setLastOrderJson(orderData);
          if (orderData?.status && orderData.status !== 'PENDENTE') {
            setOrderPollState('confirmed');
            return;
          }
        }
      } catch (err) {
        console.error('Erro ao consultar status do pedido:', err);
      }

      if (cancelled) return;
      if (attempts >= ORDER_POLL_MAX_ATTEMPTS) {
        setOrderPollState('timeout');
        return;
      }

      timerId = window.setTimeout(pollOrderStatus, ORDER_POLL_INTERVAL_MS);
    };

    timerId = window.setTimeout(pollOrderStatus, ORDER_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timerId) window.clearTimeout(timerId);
    };
  }, [trackedOrderId, orderPollState, API_URL]);

  // Busca semântica via API Gateway -> Lambda -> Amazon Bedrock (com debounce de 400ms e fallback local)
  const executeSemanticSearch = async (rawQuery) => {
    const query = rawQuery.trim();
    if (!query) {
      if (searchAbortRef.current) searchAbortRef.current.abort();
      setSemanticResults(null);
      setSearchMode('local');
      setIsSearching(false);
      return;
    }

    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }

    const controller = new AbortController();
    searchAbortRef.current = controller;
    setIsSearching(true);

    try {
      const response = await fetch(`${API_URL}/search?q=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error('Formato inesperado na resposta da busca semântica.');
      }

      setSemanticResults(data);
      setSearchMode('semantic');
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.warn('Busca semântica indisponível, utilizando filtro local como fallback:', err);
      setSemanticResults(null);
      setSearchMode('local');
    } finally {
      if (!controller.signal.aborted) {
        setIsSearching(false);
      }
    }
  };

  const handleSearchChange = (nextValue) => {
    setSearchTerm(nextValue);
    if (!nextValue.trim()) {
      if (searchDebounceRef.current) window.clearTimeout(searchDebounceRef.current);
      if (searchAbortRef.current) searchAbortRef.current.abort();
      setSemanticResults(null);
      setSearchMode('local');
      setIsSearching(false);
    }
  };

  useEffect(() => {
    const query = searchTerm.trim();
    if (searchDebounceRef.current) {
      window.clearTimeout(searchDebounceRef.current);
    }

    if (!query) {
      return undefined;
    }

    searchDebounceRef.current = window.setTimeout(() => {
      executeSemanticSearch(query);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      if (searchDebounceRef.current) {
        window.clearTimeout(searchDebounceRef.current);
      }
    };
  }, [searchTerm]);

  // Header scroll shadow
  useEffect(() => {
    const handleScroll = () => setIsScrolled(window.scrollY > 12);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Escape key closes modals / drawers
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (quickViewProduct) setQuickViewProduct(null);
        else if (isDiagramZoomed) setIsDiagramZoomed(false);
        else if (isCartOpen) {
          setIsCartOpen(false);
          setCheckoutStep('cart');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [quickViewProduct, isDiagramZoomed, isCartOpen]);

  // Featured products for the editorial hero carousel
  const featuredProducts = useMemo(() => products.slice(0, 3), [products]);

  useEffect(() => {
    if (featuredProducts.length <= 1 || heroPaused || currentView !== 'store') return undefined;
    const interval = setInterval(() => {
      setHeroIndex((prev) => (prev + 1) % featuredProducts.length);
    }, 6000);
    return () => clearInterval(interval);
  }, [featuredProducts.length, heroPaused, currentView]);

  const activeHeroProduct = featuredProducts[heroIndex] || products[0] || null;

  // Department showcase items built dynamically from real catalog products
  const departments = useMemo(() => {
    const deptNames = ['Eletrônicos', 'Calçados', 'Acessórios', 'Casa'];
    return deptNames.map((name) => {
      const items = products.filter((p) => p.category === name);
      return {
        name,
        count: items.length,
        cover: items[0]?.image || '',
      };
    });
  }, [products]);

  const triggerToast = (productName) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ productName, id: Date.now() });
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  };

  // Carrinho
  const addToCart = (product, openDrawer = false) => {
    setCart((prevCart) => {
      const existing = prevCart.find((item) => item.id === product.id);
      if (existing) {
        return prevCart.map((item) =>
          item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prevCart, { ...product, quantity: 1 }];
    });

    setCartBump(true);
    setTimeout(() => setCartBump(false), 450);

    if (openDrawer) {
      setCheckoutStep('cart');
      setIsCartOpen(true);
    } else {
      triggerToast(product.name);
    }
  };

  const updateQuantity = (id, delta) => {
    setCart((prevCart) =>
      prevCart
        .map((item) => {
          if (item.id === id) {
            const newQty = item.quantity + delta;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean)
    );
  };

  const removeFromCart = (id) => {
    setCart((prevCart) => prevCart.filter((item) => item.id !== id));
  };

  const toggleFavorite = (productId) => {
    setFavorites((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  const totalCartItems = cart.reduce((acc, item) => acc + item.quantity, 0);
  const totalCartPrice = cart.reduce((acc, item) => acc + item.price * item.quantity, 0);

  // Busca (semântica com fallback local), categorias, favoritos e ordenação
  const filteredProducts = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();

    let list;
    if (query && searchMode === 'semantic' && Array.isArray(semanticResults)) {
      const aboveThreshold = semanticResults.filter(
        (item) => typeof item.score === 'number' && item.score >= SEMANTIC_MIN_SCORE
      );
      const rankedBase = aboveThreshold.length > 0 ? aboveThreshold : semanticResults.slice(0, 3);
      list = rankedBase.filter((product) => {
        const matchesCategory = selectedCategory === 'Todos' || product.category === selectedCategory;
        const matchesFavorites = !onlyFavorites || favorites.includes(product.id);
        return matchesCategory && matchesFavorites;
      });
    } else {
      list = products.filter((product) => {
        const matchesSearch =
          !query ||
          product.name.toLowerCase().includes(query) ||
          product.description.toLowerCase().includes(query) ||
          product.category.toLowerCase().includes(query);
        const matchesCategory = selectedCategory === 'Todos' || product.category === selectedCategory;
        const matchesFavorites = !onlyFavorites || favorites.includes(product.id);
        return matchesSearch && matchesCategory && matchesFavorites;
      });
    }

    if (sortBy === 'price-asc') return [...list].sort((a, b) => a.price - b.price);
    if (sortBy === 'price-desc') return [...list].sort((a, b) => b.price - a.price);
    if (sortBy === 'name-asc') return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return list;
  }, [products, semanticResults, searchMode, searchTerm, selectedCategory, onlyFavorites, favorites, sortBy]);

  const getCategoryCount = (cat) => {
    if (cat === 'Todos') return products.length;
    return products.filter((product) => product.category === cat).length;
  };

  const getCartQuantity = (productId) => {
    const found = cart.find((item) => item.id === productId);
    return found ? found.quantity : 0;
  };

  const jumpToCatalog = (category = null) => {
    setCurrentView('store');
    if (category) {
      setSelectedCategory(category);
      setOnlyFavorites(false);
    }
    requestAnimationFrame(() => {
      const el = document.getElementById('catalogo');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const resetAllFilters = () => {
    handleSearchChange('');
    setSelectedCategory('Todos');
    setOnlyFavorites(false);
    setSortBy('featured');
  };

  const handleScrollToProduct = (productId) => {
    setCurrentView('store');
    resetAllFilters();
    window.setTimeout(() => {
      const el = document.getElementById(`produto-${productId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
  };

  const hasActiveFilters = Boolean(searchTerm || selectedCategory !== 'Todos' || onlyFavorites);

  // Envio do pedido para a API AWS (preços e total calculados exclusivamente no servidor)
  const handleCheckoutSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.address.trim()) {
      alert('Por favor, preencha todos os campos.');
      return;
    }

    const orderPayload = {
      cliente: {
        nome: formData.name.trim(),
        endereco: formData.address.trim(),
      },
      formaPagamento: formData.payment,
      itens: cart.map((item) => ({
        id: item.id,
        quantidade: item.quantity,
      })),
    };

    try {
      setIsSubmitting(true);
      const response = await fetch(`${API_URL}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderPayload),
      });
      const savedOrder = await response.json();

      if (!response.ok) {
        alert(savedOrder?.error || 'Erro ao registrar pedido na API.');
        return;
      }

      setLastOrderJson(savedOrder);
      setTrackedOrderId(savedOrder.orderId || null);
      setOrderPollState(savedOrder.status === 'PENDENTE' ? 'polling' : 'confirmed');
      console.log('=== PEDIDO SALVO NO DYNAMODB E ENVIADO AO EVENTBRIDGE -> SQS ===');
      console.log(JSON.stringify(savedOrder, null, 2));

      setCheckoutStep('success');
      setCart([]);
    } catch (err) {
      console.error('Erro ao enviar pedido:', err);
      alert('Erro ao registrar pedido na API.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="app-container">
      {/* Faixa Superior de Loja */}
      <div className="announcement-bar">
        <div className="announcement-inner">
          <div className="announcement-items">
            <span>Envio para todo o Brasil</span>
            <span className="announcement-sep" aria-hidden="true">•</span>
            <span>Pix, Cartão de Crédito ou Boleto Bancário</span>
            <span className="announcement-sep" aria-hidden="true">•</span>
            <span>Catálogo atualizado em tempo real</span>
          </div>
          <button
            type="button"
            className="announcement-link"
            onClick={() => setCurrentView(currentView === 'store' ? 'como-fiz' : 'store')}
          >
            {currentView === 'store' ? 'Arquitetura & /como-fiz →' : '← Voltar à vitrine'}
          </button>
        </div>
      </div>

      {/* Cabeçalho Principal */}
      <header className={`store-header ${isScrolled ? 'scrolled' : ''}`}>
        <div className="header-main">
          <button
            type="button"
            className="brand-btn"
            onClick={() => {
              setCurrentView('store');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            aria-label="Página inicial da Super Store"
          >
            <span className="brand-monogram" aria-hidden="true">SS</span>
            <span className="brand-wordmark">
              <span className="brand-name">Super Store</span>
              <span className="brand-sub">Tecnologia &amp; Lifestyle</span>
            </span>
          </button>

          {currentView === 'store' ? (
            <div className="header-center">
              <nav className="header-nav" aria-label="Departamentos">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`nav-cat-link ${selectedCategory === cat && !onlyFavorites ? 'active' : ''}`}
                    onClick={() => jumpToCatalog(cat)}
                  >
                    {cat}
                  </button>
                ))}
              </nav>

              <div className="header-search">
                <span className="header-search-icon" aria-hidden="true">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                </span>
                <input
                  type="search"
                  className="header-search-input"
                  aria-label="Buscar produtos na loja"
                  placeholder="Busque por ideia ou produto (ex: ouvir música, corrida...)"
                  value={searchTerm}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchTerm.trim()) {
                      if (searchDebounceRef.current) {
                        window.clearTimeout(searchDebounceRef.current);
                      }
                      executeSemanticSearch(searchTerm);
                      jumpToCatalog();
                    }
                  }}
                />
                {isSearching ? (
                  <span className="header-search-status" role="status" aria-live="polite">
                    Buscando...
                  </span>
                ) : searchTerm ? (
                  <button
                    type="button"
                    className="header-search-clear"
                    onClick={() => handleSearchChange('')}
                    aria-label="Limpar busca"
                  >
                    &times;
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div />
          )}

          <div className="header-actions">
            {currentView === 'store' ? (
              <>
                <button
                  type="button"
                  className={`icon-action-btn ${onlyFavorites ? 'active-filter' : ''}`}
                  onClick={() => {
                    setOnlyFavorites((prev) => !prev);
                    jumpToCatalog();
                  }}
                  aria-label={`Filtrar favoritos (${favorites.length})`}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill={onlyFavorites ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                  </svg>
                  <span className="icon-btn-label">Favoritos</span>
                  {favorites.length > 0 && <span className="mini-counter">{favorites.length}</span>}
                </button>

                <button
                  type="button"
                  className={`bag-btn ${cartBump ? 'bump' : ''}`}
                  onClick={() => {
                    setCheckoutStep('cart');
                    setIsCartOpen(true);
                  }}
                  aria-label={`Abrir sacola com ${totalCartItems} itens`}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                    <line x1="3" y1="6" x2="21" y2="6" />
                    <path d="M16 10a4 4 0 0 1-8 0" />
                  </svg>
                  <span className="icon-btn-label">Sacola</span>
                  {totalCartItems > 0 && (
                    <span className="bag-subtotal tabular-nums">{formatBRL(totalCartPrice)}</span>
                  )}
                  <span className="bag-count tabular-nums">{totalCartItems}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="bag-btn"
                onClick={() => setCurrentView('store')}
              >
                Voltar à Loja
              </button>
            )}
          </div>
        </div>
      </header>

      {currentView === 'como-fiz' ? (
        <main className="como-fiz-container">
          <div className="como-fiz-header">
            <h1>Página /como-fiz &amp; Documentação Técnica</h1>
            <p className="como-fiz-subtitle">
              Arquitetura serverless orientada a eventos e decisões de engenharia da Super Store.
            </p>
          </div>

          <section className="doc-card">
            <div className="doc-card-head">
              <h3>Arquitetura Serverless na AWS (Desafio 1)</h3>
              <button
                type="button"
                className="zoom-pill-btn"
                onClick={() => setIsDiagramZoomed(true)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  <line x1="11" y1="8" x2="11" y2="14" />
                  <line x1="8" y1="11" x2="14" y2="11" />
                </svg>
                Ampliar diagrama
              </button>
            </div>

            <p className="doc-card-desc">
              Entrega global via <strong>Amazon CloudFront + S3</strong> integrada ao back-end orientado a eventos com{' '}
              <strong>API Gateway, AWS Lambda, EventBridge, SQS + DLQ e DynamoDB</strong>. <em>(Clique na imagem para ampliar)</em>
            </p>

            <div
              className="diagram-frame"
              onClick={() => setIsDiagramZoomed(true)}
              title="Clique para ampliar o diagrama"
            >
              <img
                src={arquiteturaImg}
                alt="Diagrama de Arquitetura Serverless na AWS - Super Store"
              />
            </div>
          </section>

          {isDiagramZoomed && (
            <div
              className="lightbox-overlay"
              onClick={() => setIsDiagramZoomed(false)}
            >
              <div
                className="lightbox-modal"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="lightbox-header">
                  <span>
                    Arquitetura Serverless AWS — Super Store (Role horizontalmente para inspecionar)
                  </span>
                  <button
                    type="button"
                    className="zoom-pill-btn"
                    onClick={() => setIsDiagramZoomed(false)}
                  >
                    ✕ Fechar
                  </button>
                </div>
                <img
                  src={arquiteturaImg}
                  alt="Diagrama de Arquitetura Ampliado"
                  className="lightbox-img"
                />
              </div>
            </div>
          )}

          <section className="doc-card">
            <h3>Vídeo de Apresentação</h3>
            <div className="video-wrapper">
              <iframe
                className="self-hosted-video"
                src="https://www.youtube.com/embed/RSrTfDwu_zE"
                title="Como fiz minha loja"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              ></iframe>
            </div>
            <span className="video-tip">
              Apresentação técnica detalhada do projeto e auditoria Lighthouse.
            </span>
          </section>

          <section className="doc-card">
            <h3>Resumo Geral do Desenvolvimento &amp; Evoluções do Desafio 1</h3>
            <ul className="summary-list">
              <li>
                <strong>Arquitetura Headless Commerce:</strong> Catálogo servido via API HTTP (<code>GET /products</code>) integrada ao Amazon DynamoDB (<code>ProductsTable</code>), com front-end React + Vite entregue via Amazon S3 + CloudFront.
              </li>
              <li>
                <strong>Validação Estrita no Servidor (<code>createOrder</code>):</strong> Sem spread de payload do cliente; valida itens e quantidades inteiras maiores que zero, consulta preços autoritativos na <code>ProductsTable</code> (retornando <code>400</code>/<code>404</code> quando inválido), gera <code>orderId</code> com <code>crypto.randomUUID()</code> e força <code>status: &quot;PENDENTE&quot;</code>.
              </li>
              <li>
                <strong>Resiliência com SQS + DLQ e Idempotência (<code>processOrder</code>):</strong> A regra <code>PedidoCriado</code> do EventBridge encaminha eventos para a fila <code>OrdersQueue</code> (com <code>OrdersDlq</code> e <code>maxReceiveCount: 3</code>). A Lambda consome via <code>SqsEventSource</code> e atualiza o DynamoDB com <code>ConditionExpression</code> (<code>attribute_exists(orderId) AND #status = :pendente</code>), tratando duplicatas sem reenvio à DLQ.
              </li>
              <li>
                <strong>Consulta de Pedido, Polling e Persistência:</strong> Nova rota <code>GET /orders/&#123;id&#125;</code> (<code>getOrder</code>) consultada via polling em tempo real após o checkout até a confirmação do pedido, somada à persistência da sacola no <code>localStorage</code>.
              </li>
              <li>
                <strong>Testes Automatizados (CDK) e GEO:</strong> Suite de testes em <code>infra/test/</code> com <code>aws-cdk-lib/assertions</code> validando SQS/DLQ, Lambdas, rotas e EventBridge, além de JSON-LD completo (<code>OnlineStore</code> + <code>ItemList</code> dos 9 produtos), fallback <code>&lt;noscript&gt;</code> e <code>robots.txt</code>.
              </li>
            </ul>
          </section>

          <button
            type="button"
            className="primary-action-btn back-store-btn"
            onClick={() => setCurrentView('store')}
          >
            Voltar para a Loja Virtual
          </button>
        </main>
      ) : (
        <>
          {/* Hero Editorial com Vitrine Rotativa de Produtos Reais */}
          <section
            className="hero-editorial"
            onMouseEnter={() => setHeroPaused(true)}
            onMouseLeave={() => setHeroPaused(false)}
          >
            <div className="container">
              <div className="hero-grid">
                <div className="hero-copy" key={activeHeroProduct ? activeHeroProduct.id : 'hero-default'}>
                  <span className="hero-kicker">
                    <span className="hero-kicker-line" aria-hidden="true"></span>
                    {activeHeroProduct ? `Destaque em ${activeHeroProduct.category}` : 'Coleção Super Store'}
                  </span>

                  <h1 className="hero-title">
                    {activeHeroProduct ? activeHeroProduct.name : 'Tecnologia, Estilo e Casa em Um Só Lugar'}
                  </h1>

                  <p className="hero-desc">
                    {activeHeroProduct
                      ? activeHeroProduct.description
                      : 'Curadoria de eletrônicos, calçados, acessórios e itens essenciais com disponibilidade imediata e checkout simplificado.'}
                  </p>

                  {activeHeroProduct && (
                    <div className="hero-price-row">
                      <span className="hero-price tabular-nums">{formatBRL(activeHeroProduct.price)}</span>
                      <span className="hero-price-meta">Pix, Cartão de Crédito ou Boleto</span>
                    </div>
                  )}

                  <div className="hero-actions">
                    {activeHeroProduct ? (
                      <>
                        <button
                          type="button"
                          className="btn-store-primary"
                          onClick={() => addToCart(activeHeroProduct, true)}
                        >
                          Comprar agora
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <line x1="5" y1="12" x2="19" y2="12" />
                            <polyline points="12 5 19 12 12 19" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="btn-store-outline"
                          onClick={() => setQuickViewProduct(activeHeroProduct)}
                        >
                          Ver detalhes
                        </button>
                      </>
                    ) : (
                      <a href="#catalogo" className="btn-store-primary">
                        Explorar catálogo
                      </a>
                    )}
                  </div>

                  {featuredProducts.length > 1 && (
                    <div className="hero-slider-controls" aria-label="Navegação de destaques">
                      <div className="hero-dots">
                        {featuredProducts.map((item, idx) => (
                          <button
                            key={item.id}
                            type="button"
                            className="hero-dot-btn"
                            onClick={() => setHeroIndex(idx)}
                            aria-label={`Ver destaque: ${item.name}`}
                            aria-current={idx === heroIndex ? 'true' : 'false'}
                          >
                            {idx === heroIndex && (
                              <span
                                key={`${heroIndex}-${heroPaused}`}
                                className="hero-dot-progress"
                                style={{ animationPlayState: heroPaused ? 'paused' : 'running' }}
                              />
                            )}
                          </button>
                        ))}
                      </div>

                      <div className="hero-arrows">
                        <button
                          type="button"
                          className="hero-arrow-btn"
                          aria-label="Destaque anterior"
                          onClick={() =>
                            setHeroIndex((prev) => (prev - 1 + featuredProducts.length) % featuredProducts.length)
                          }
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="15 18 9 12 15 6" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className="hero-arrow-btn"
                          aria-label="Próximo destaque"
                          onClick={() => setHeroIndex((prev) => (prev + 1) % featuredProducts.length)}
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="9 18 15 12 9 6" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="hero-visual-wrap">
                  {activeHeroProduct ? (
                    <div
                      className="hero-stage"
                      onClick={() => setQuickViewProduct(activeHeroProduct)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setQuickViewProduct(activeHeroProduct);
                        }
                      }}
                      aria-label={`Ver detalhes de ${activeHeroProduct.name}`}
                    >
                      <img
                        key={activeHeroProduct.id}
                        src={activeHeroProduct.image}
                        alt={activeHeroProduct.name}
                      />
                      <div className="hero-floating-tag">
                        <div>
                          <strong>{activeHeroProduct.name}</strong>
                          <span>SKU #{activeHeroProduct.id} • {activeHeroProduct.category}</span>
                        </div>
                        <span className="hero-floating-pill">Em estoque</span>
                      </div>
                    </div>
                  ) : (
                    <div className="hero-stage skeleton-box" />
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Navegue por Departamentos */}
          {!loading && departments.some((d) => d.count > 0) && (
            <section className="departments-section">
              <div className="container">
                <div className="section-heading-row">
                  <div>
                    <span className="section-eyebrow">Departamentos</span>
                    <h2>Navegue por Categoria</h2>
                  </div>
                  {selectedCategory !== 'Todos' && (
                    <button
                      type="button"
                      className="reset-link-btn"
                      onClick={() => setSelectedCategory('Todos')}
                    >
                      Ver todos os departamentos
                    </button>
                  )}
                </div>

                <div className="departments-grid">
                  {departments.map((dept) => (
                    <button
                      key={dept.name}
                      type="button"
                      className={`dept-card ${selectedCategory === dept.name ? 'active' : ''}`}
                      onClick={() => jumpToCatalog(dept.name)}
                    >
                      {dept.cover && <img src={dept.cover} alt={dept.name} loading="lazy" />}
                      <div className="dept-card-overlay">
                        <span className="dept-card-name">{dept.name}</span>
                        <span className="dept-card-count">
                          {dept.count} {dept.count === 1 ? 'produto' : 'produtos'}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Catálogo Principal */}
          <main id="catalogo" className="catalog-section">
            <div className="container">
              <div className="section-heading-row" style={{ marginBottom: '0.5rem' }}>
                <div>
                  <span className="section-eyebrow">Vitrine</span>
                  <h2>
                    {onlyFavorites
                      ? 'Seus Favoritos'
                      : selectedCategory === 'Todos'
                        ? 'Catálogo Completo'
                        : selectedCategory}
                  </h2>
                </div>
              </div>

              <div className="catalog-toolbar">
                <div className="filter-pills" role="tablist" aria-label="Filtrar por categoria">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={selectedCategory === cat && !onlyFavorites}
                      className={`filter-pill ${selectedCategory === cat && !onlyFavorites ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedCategory(cat);
                        setOnlyFavorites(false);
                      }}
                    >
                      <span>{cat}</span>
                      {!loading && (
                        <span className="filter-pill-count tabular-nums">{getCategoryCount(cat)}</span>
                      )}
                    </button>
                  ))}
                </div>

                <div className="catalog-right-controls">
                  {isSearching && (
                    <span className="semantic-status-pill is-loading" role="status" aria-live="polite">
                      Buscando...
                    </span>
                  )}
                  {!isSearching && searchTerm.trim() && searchMode === 'semantic' && (
                    <span className="semantic-status-pill">
                      Busca semântica IA
                    </span>
                  )}
                  <span className="results-label tabular-nums">
                    <strong>{filteredProducts.length}</strong>{' '}
                    {filteredProducts.length === 1 ? 'item' : 'itens'}
                  </span>

                  <select
                    aria-label="Ordenar produtos"
                    className="sort-select"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value)}
                  >
                    <option value="featured">Ordenar: Destaques</option>
                    <option value="price-asc">Menor preço</option>
                    <option value="price-desc">Maior preço</option>
                    <option value="name-asc">Nome (A–Z)</option>
                  </select>

                  {hasActiveFilters && (
                    <button type="button" className="reset-link-btn" onClick={resetAllFilters}>
                      Limpar filtros
                    </button>
                  )}
                </div>
              </div>

              {loading ? (
                <div className="product-grid" aria-busy="true" aria-label="Carregando catálogo">
                  {[1, 2, 3, 4, 5, 6].map((item) => (
                    <div key={item} className="product-card skeleton-card">
                      <div className="skeleton-box skeleton-img"></div>
                      <div className="card-body">
                        <div className="skeleton-box skeleton-line short"></div>
                        <div className="skeleton-box skeleton-line title"></div>
                        <div className="skeleton-box skeleton-line"></div>
                        <div className="skeleton-box skeleton-line medium"></div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="product-grid">
                  {filteredProducts.length > 0 ? (
                    filteredProducts.map((product, idx) => {
                      const qtyInCart = getCartQuantity(product.id);
                      const isFav = favorites.includes(product.id);
                      return (
                        <article
                          key={product.id}
                          id={`produto-${product.id}`}
                          className="product-card"
                          style={{ animationDelay: `${Math.min(idx * 55, 330)}ms` }}
                        >
                          <div
                            className="card-media"
                            onClick={() => setQuickViewProduct(product)}
                          >
                            <img src={product.image} alt={product.name} loading="lazy" />

                            <div className="card-top-badges">
                              <span className="card-cat-tag">{product.category}</span>
                              {searchMode === 'semantic' && typeof product.score === 'number' && (
                                <span className="card-score-tag tabular-nums">
                                  {Math.round(product.score * 100)}% relevância
                                </span>
                              )}
                              {qtyInCart > 0 && (
                                <span className="card-qty-tag tabular-nums">
                                  {qtyInCart} na sacola
                                </span>
                              )}
                            </div>

                            <button
                              type="button"
                              className={`wishlist-btn ${isFav ? 'is-fav' : ''}`}
                              aria-label={isFav ? `Remover ${product.name} dos favoritos` : `Salvar ${product.name} nos favoritos`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavorite(product.id);
                              }}
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill={isFav ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                              </svg>
                            </button>

                            <div className="card-hover-bar">
                              <button
                                type="button"
                                className="quick-view-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setQuickViewProduct(product);
                                }}
                              >
                                Visualização rápida
                              </button>
                            </div>
                          </div>

                          <div className="card-body">
                            <div className="card-status-line">
                              <span className="stock-badge">
                                <span className="stock-dot" aria-hidden="true"></span>
                                Em estoque
                              </span>
                              <span className="sku-code">SKU #{product.id}</span>
                            </div>

                            <button
                              type="button"
                              className="card-title-btn"
                              onClick={() => setQuickViewProduct(product)}
                            >
                              <h3>{product.name}</h3>
                            </button>

                            <p className="card-desc">{product.description}</p>

                            <div className="card-footer">
                              <div className="price-col">
                                <span className="price-value tabular-nums">
                                  {formatBRL(product.price)}
                                </span>
                                <span className="price-sub">Pix, Cartão ou Boleto</span>
                              </div>

                              <button
                                type="button"
                                className="add-bag-btn"
                                onClick={() => addToCart(product, false)}
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <line x1="12" y1="5" x2="12" y2="19" />
                                  <line x1="5" y1="12" x2="19" y2="12" />
                                </svg>
                                Adicionar
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })
                  ) : (
                    <div className="empty-state">
                      <div className="empty-state-icon" aria-hidden="true">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="11" cy="11" r="8" />
                          <line x1="21" y1="21" x2="16.65" y2="16.65" />
                        </svg>
                      </div>
                      <h3>Nenhum produto encontrado</h3>
                      <p>Tente ajustar os termos da busca ou limpar os filtros ativos.</p>
                      <button type="button" className="btn-store-outline" onClick={resetAllFilters}>
                        Ver todo o catálogo
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </main>

          {/* Faixa de Confiança de Varejo */}
          <section className="trust-strip" aria-label="Diferenciais da loja">
            <div className="container">
              <div className="trust-grid">
                <div className="trust-item">
                  <div className="trust-icon" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="1" y="3" width="15" height="13" />
                      <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
                      <circle cx="5.5" cy="18.5" r="2.5" />
                      <circle cx="18.5" cy="18.5" r="2.5" />
                    </svg>
                  </div>
                  <div>
                    <strong>Entrega Nacional</strong>
                    <span>Pedidos expedidos para todos os estados com confirmação online.</span>
                  </div>
                </div>

                <div className="trust-item">
                  <div className="trust-icon" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
                      <line x1="1" y1="10" x2="23" y2="10" />
                    </svg>
                  </div>
                  <div>
                    <strong>Múltiplos Pagamentos</strong>
                    <span>Finalize sua compra com Pix, Cartão de Crédito ou Boleto Bancário.</span>
                  </div>
                </div>

                <div className="trust-item">
                  <div className="trust-icon" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    </svg>
                  </div>
                  <div>
                    <strong>Checkout Seguro</strong>
                    <span>Conexão HTTPS via CloudFront e registro confiável em API serverless.</span>
                  </div>
                </div>

                <div className="trust-item">
                  <div className="trust-icon" aria-hidden="true">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                    </svg>
                  </div>
                  <div>
                    <strong>Processamento Ágil</strong>
                    <span>Confirmação de pedidos orientada a eventos em tempo real na AWS.</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* Modal de Visualização Rápida do Produto */}
      {quickViewProduct && (
        <div
          className="modal-overlay"
          onClick={() => setQuickViewProduct(null)}
          role="dialog"
          aria-modal="true"
          aria-label={quickViewProduct.name}
        >
          <div className="pdp-modal" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="pdp-close-btn"
              aria-label="Fechar detalhes do produto"
              onClick={() => setQuickViewProduct(null)}
            >
              &times;
            </button>

            <div className="pdp-media">
              <img src={quickViewProduct.image} alt={quickViewProduct.name} />
            </div>

            <div className="pdp-info">
              <span className="pdp-breadcrumb">
                Super Store / {quickViewProduct.category}
              </span>
              <h2>{quickViewProduct.name}</h2>
              <div className="pdp-price tabular-nums">{formatBRL(quickViewProduct.price)}</div>
              <p className="pdp-desc">{quickViewProduct.description}</p>

              <div className="pdp-meta-list">
                <div className="pdp-meta-row">
                  <span>Disponibilidade</span>
                  <strong style={{ color: 'var(--accent-emerald)' }}>Em estoque</strong>
                </div>
                <div className="pdp-meta-row">
                  <span>Categoria</span>
                  <strong>{quickViewProduct.category}</strong>
                </div>
                <div className="pdp-meta-row">
                  <span>Código SKU</span>
                  <strong className="tabular-nums">#{quickViewProduct.id}</strong>
                </div>
                <div className="pdp-meta-row">
                  <span>Pagamento</span>
                  <strong>Pix, Cartão ou Boleto</strong>
                </div>
              </div>

              <div className="pdp-actions">
                <button
                  type="button"
                  className="btn-store-primary"
                  onClick={() => {
                    const selected = quickViewProduct;
                    setQuickViewProduct(null);
                    addToCart(selected, true);
                  }}
                >
                  Comprar agora
                </button>
                <button
                  type="button"
                  className="btn-store-outline"
                  onClick={() => {
                    const selected = quickViewProduct;
                    setQuickViewProduct(null);
                    addToCart(selected, false);
                  }}
                >
                  + Sacola
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Notificação Toast ao Adicionar Produto */}
      {toast && (
        <div className="toast-container" role="status" aria-live="polite" key={toast.id}>
          <div className="toast-card">
            <span className="toast-check" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </span>
            <div className="toast-body">
              <strong>{toast.productName}</strong>
              <span>Adicionado à sua sacola</span>
            </div>
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                setToast(null);
                setCheckoutStep('cart');
                setIsCartOpen(true);
              }}
            >
              Ver sacola
            </button>
          </div>
        </div>
      )}

      {/* Sacola Lateral / Checkout Drawer */}
      {isCartOpen && (
        <div
          className="drawer-overlay"
          onClick={() => {
            setIsCartOpen(false);
            setCheckoutStep('cart');
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Sacola de compras"
        >
          <div className="drawer-content" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div className="drawer-header-top">
                <h3>
                  {checkoutStep === 'cart' && `Sua Sacola (${totalCartItems})`}
                  {checkoutStep === 'form' && 'Entrega e Pagamento'}
                  {checkoutStep === 'success' && 'Pedido Confirmado'}
                </h3>
                <button
                  type="button"
                  className="close-x"
                  aria-label="Fechar sacola"
                  onClick={() => {
                    setIsCartOpen(false);
                    setCheckoutStep('cart');
                  }}
                >
                  &times;
                </button>
              </div>

              <div className="drawer-steps" aria-label="Etapas do checkout">
                <span className={`drawer-step ${checkoutStep === 'cart' ? 'active' : 'done'}`}>
                  1. Sacola
                </span>
                <span>/</span>
                <span
                  className={`drawer-step ${
                    checkoutStep === 'form' ? 'active' : checkoutStep === 'success' ? 'done' : ''
                  }`}
                >
                  2. Entrega e Pagamento
                </span>
                <span>/</span>
                <span className={`drawer-step ${checkoutStep === 'success' ? 'active' : ''}`}>
                  3. Confirmação
                </span>
              </div>
            </div>

            {checkoutStep === 'cart' && (
              <>
                <div className="drawer-body">
                  {cart.length === 0 ? (
                    <div className="empty-cart-box">
                      <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                        <line x1="3" y1="6" x2="21" y2="6" />
                        <path d="M16 10a4 4 0 0 1-8 0" />
                      </svg>
                      <p>Sua sacola está vazia no momento.</p>
                      <button
                        type="button"
                        className="btn-store-outline"
                        onClick={() => setIsCartOpen(false)}
                      >
                        Continuar comprando
                      </button>
                    </div>
                  ) : (
                    cart.map((item) => (
                      <div key={item.id} className="cart-row">
                        <img src={item.image} alt={item.name} className="cart-row-thumb" />
                        <div className="cart-row-info">
                          <span className="cart-row-cat">{item.category}</span>
                          <h4>{item.name}</h4>
                          <span className="cart-row-price tabular-nums">
                            {formatBRL(item.price)}
                          </span>
                        </div>
                        <div className="cart-row-controls">
                          <div className="qty-controls">
                            <button
                              type="button"
                              aria-label={`Diminuir quantidade de ${item.name}`}
                              onClick={() => updateQuantity(item.id, -1)}
                            >
                              −
                            </button>
                            <span className="tabular-nums">{item.quantity}</span>
                            <button
                              type="button"
                              aria-label={`Aumentar quantidade de ${item.name}`}
                              onClick={() => updateQuantity(item.id, 1)}
                            >
                              +
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeFromCart(item.id)}
                            className="trash-btn"
                          >
                            Remover
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {cart.length > 0 && (
                  <div className="drawer-footer">
                    <div className="total-row">
                      <span>Subtotal ({totalCartItems} {totalCartItems === 1 ? 'item' : 'itens'})</span>
                      <strong className="tabular-nums">{formatBRL(totalCartPrice)}</strong>
                    </div>
                    <button
                      type="button"
                      className="primary-action-btn"
                      onClick={() => setCheckoutStep('form')}
                    >
                      Finalizar compra
                    </button>
                  </div>
                )}
              </>
            )}

            {checkoutStep === 'form' && (
              <form onSubmit={handleCheckoutSubmit} className="checkout-form-container">
                <div className="drawer-body">
                  <h4 className="checkout-section-title">Dados de Entrega e Pagamento</h4>

                  <div className="form-group">
                    <label htmlFor="checkout-name">Nome Completo</label>
                    <input
                      id="checkout-name"
                      type="text"
                      placeholder="Ex: Kaléu Victor"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="checkout-address">Endereço de Entrega</label>
                    <input
                      id="checkout-address"
                      type="text"
                      placeholder="Ex: Rua Principal, 100"
                      value={formData.address}
                      onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="checkout-payment">Forma de Pagamento</label>
                    <select
                      id="checkout-payment"
                      value={formData.payment}
                      onChange={(e) => setFormData({ ...formData, payment: e.target.value })}
                    >
                      <option value="Cartão de Crédito">Cartão de Crédito</option>
                      <option value="Boleto Bancário">Boleto Bancário</option>
                      <option value="Pix">Pix</option>
                    </select>
                  </div>

                  <div className="checkout-summary-box">
                    <span>Total do pedido</span>
                    <strong className="tabular-nums">{formatBRL(totalCartPrice)}</strong>
                  </div>
                </div>

                <div className="drawer-footer form-actions-row">
                  <button
                    type="button"
                    className="secondary-action-btn"
                    onClick={() => setCheckoutStep('cart')}
                  >
                    Voltar
                  </button>
                  <button
                    type="submit"
                    className="primary-action-btn"
                    disabled={isSubmitting}
                  >
                    {isSubmitting ? 'Registrando...' : 'Confirmar Pedido'}
                  </button>
                </div>
              </form>
            )}

            {checkoutStep === 'success' && (
              <div className="drawer-body success-body">
                <div
                  className={`success-badge ${lastOrderJson?.status === 'PENDENTE' ? 'is-pending' : ''}`}
                  aria-hidden="true"
                >
                  {lastOrderJson?.status === 'PENDENTE' ? (
                    <span className="status-spinner" />
                  ) : (
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </div>

                <h3>
                  {lastOrderJson?.status && lastOrderJson.status !== 'PENDENTE'
                    ? 'Pedido Confirmado!'
                    : 'Pedido Registrado!'}
                </h3>
                <p>
                  Obrigado, <strong>{lastOrderJson?.cliente?.nome || formData.name}</strong>!
                </p>
                <p>
                  Pagamento via <strong>{lastOrderJson?.formaPagamento || formData.payment}</strong>.
                </p>

                {lastOrderJson && (
                  <div className="order-status-card" aria-live="polite">
                    <div className="order-status-row">
                      <span>Código do pedido</span>
                      <strong className="order-id-code">{lastOrderJson.orderId}</strong>
                    </div>
                    <div className="order-status-row">
                      <span>Status atual</span>
                      <span
                        className={`order-status-pill ${
                          lastOrderJson.status === 'PENDENTE' ? 'pending' : 'confirmed'
                        }`}
                      >
                        {lastOrderJson.status === 'PENDENTE' && (
                          <span className="status-dot-pulse" aria-hidden="true" />
                        )}
                        {lastOrderJson.status}
                      </span>
                    </div>
                    <div className="order-status-row">
                      <span>Total validado</span>
                      <strong className="tabular-nums">{formatBRL(lastOrderJson.valorTotal)}</strong>
                    </div>
                    {lastOrderJson.processadoEm && (
                      <div className="order-status-row">
                        <span>Confirmado em</span>
                        <span className="tabular-nums">
                          {new Date(lastOrderJson.processadoEm).toLocaleTimeString('pt-BR')}
                        </span>
                      </div>
                    )}
                    {orderPollState === 'polling' && (
                      <p className="order-poll-hint">
                        Consultando processamento assíncrono em tempo real...
                      </p>
                    )}
                    {orderPollState === 'timeout' && lastOrderJson.status === 'PENDENTE' && (
                      <button
                        type="button"
                        className="order-retry-btn"
                        onClick={() => setOrderPollState('polling')}
                      >
                        Atualizar status agora
                      </button>
                    )}
                  </div>
                )}

                {lastOrderJson && (
                  <div className="json-preview-box">
                    <span className="json-title">Payload JSON Atual (DynamoDB)</span>
                    <pre>{JSON.stringify(lastOrderJson, null, 2)}</pre>
                  </div>
                )}

                <button
                  type="button"
                  className="primary-action-btn"
                  onClick={() => {
                    setIsCartOpen(false);
                    setCheckoutStep('cart');
                  }}
                >
                  Continuar comprando
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Rodapé Institucional */}
      <footer className="footer">
        <div className="footer-inner">
          <div>
            <div className="footer-brand-name">Super Store</div>
            <p className="footer-brand-desc">
              Loja online de tecnologia, calçados, acessórios e casa com catálogo em tempo real e checkout serverless na AWS.
            </p>
          </div>

          <div className="footer-col">
            <h4>Departamentos</h4>
            <ul className="footer-links">
              {CATEGORIES.filter((cat) => cat !== 'Todos').map((cat) => (
                <li key={cat}>
                  <button
                    type="button"
                    className="footer-link-btn"
                    onClick={() => jumpToCatalog(cat)}
                  >
                    {cat}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="footer-col">
            <h4>Institucional</h4>
            <ul className="footer-links">
              <li>
                <button
                  type="button"
                  className="footer-link-btn"
                  onClick={() => {
                    setCurrentView('store');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Início da Loja
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="footer-link-btn"
                  onClick={() => {
                    setCurrentView('como-fiz');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  Arquitetura (/como-fiz)
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="footer-link-btn"
                  onClick={() => {
                    setCheckoutStep('cart');
                    setIsCartOpen(true);
                  }}
                >
                  Minha Sacola ({totalCartItems})
                </button>
              </li>
            </ul>
          </div>

          <div className="footer-col">
            <h4>Pagamento &amp; Nuvem</h4>
            <div className="payment-pills">
              <span className="payment-pill">Pix</span>
              <span className="payment-pill">Cartão de Crédito</span>
              <span className="payment-pill">Boleto Bancário</span>
            </div>
            <p className="footer-tech-note">
              Entregue via Amazon CloudFront + S3 com API Gateway, AWS Lambda, EventBridge e DynamoDB.
            </p>
          </div>
        </div>

        <div className="footer-bottom">
          <div className="footer-bottom-inner">
            <span>&copy; 2026 Super Store. Todos os direitos reservados.</span>
            <span>Desenvolvido por Kaléu — Bootcamp AWS AI FDE for Commerce</span>
          </div>
        </div>
      </footer>

      {/* Widget Flutuante do Chatbot RAG */}
      <ChatWidget
        apiUrl={API_URL}
        onAddToCart={(product) => addToCart(product, false)}
        onViewProduct={handleScrollToProduct}
      />
    </div>
  );
}

export default App;
