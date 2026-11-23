// SmartBillingApplication.java — Complete Java Spring Boot Backend (REST API + JPA + SQLite/MySQL)
package com.smartpos.billing;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import jakarta.persistence.*;
import java.time.LocalDateTime;
import java.util.*;

@SpringBootApplication
public class SmartBillingApplication {
    public static void main(String[] args) {
        SpringApplication.run(SmartBillingApplication.class, args);
    }
}

// ==================== 1. JPA ENTITIES ====================

@Entity
@Table(name = "products")
class Product {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(unique = true, nullable = false)
    private String barcode;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false)
    private Double price;

    public Product() {}
    public Product(String barcode, String name, Double price) {
        this.barcode = barcode;
        this.name = name;
        this.price = price;
    }

    public Long getId() { return id; }
    public String getBarcode() { return barcode; }
    public void setBarcode(String barcode) { this.barcode = barcode; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public Double getPrice() { return price; }
    public void setPrice(Double price) { this.price = price; }
}

@Entity
@Table(name = "bills")
class Bill {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String invoiceNo;
    private Double subtotal;
    private Double discountAmt;
    private Double taxAmt;
    private Double total;
    private LocalDateTime createdAt = LocalDateTime.now();

    @OneToMany(cascade = CascadeType.ALL, fetch = FetchType.EAGER)
    @JoinColumn(name = "bill_id")
    private List<BillItem> items = new ArrayList<>();

    public Long getId() { return id; }
    public String getInvoiceNo() { return invoiceNo; }
    public void setInvoiceNo(String invoiceNo) { this.invoiceNo = invoiceNo; }
    public Double getSubtotal() { return subtotal; }
    public void setSubtotal(Double subtotal) { this.subtotal = subtotal; }
    public Double getDiscountAmt() { return discountAmt; }
    public void setDiscountAmt(Double discountAmt) { this.discountAmt = discountAmt; }
    public Double getTaxAmt() { return taxAmt; }
    public void setTaxAmt(Double taxAmt) { this.taxAmt = taxAmt; }
    public Double getTotal() { return total; }
    public void setTotal(Double total) { this.total = total; }
    public LocalDateTime getCreatedAt() { return createdAt; }
    public List<BillItem> getItems() { return items; }
    public void setItems(List<BillItem> items) { this.items = items; }
}

@Entity
@Table(name = "bill_items")
class BillItem {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String barcode;
    private String name;
    private Double price;
    private Integer qty;

    public Long getId() { return id; }
    public String getBarcode() { return barcode; }
    public void setBarcode(String barcode) { this.barcode = barcode; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public Double getPrice() { return price; }
    public void setPrice(Double price) { this.price = price; }
    public Integer getQty() { return qty; }
    public void setQty(Integer qty) { this.qty = qty; }
}

// ==================== 2. REPOSITORIES ====================

interface ProductRepository extends JpaRepository<Product, Long> {
    Optional<Product> findByBarcode(String barcode);
}

interface BillRepository extends JpaRepository<Bill, Long> {
    List<Bill> findAllByOrderByCreatedAtDesc();
}

// ==================== 3. REST CONTROLLERS ====================

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
class BillingController {

    private final ProductRepository productRepo;
    private final BillRepository billRepo;

    public BillingController(ProductRepository productRepo, BillRepository billRepo) {
        this.productRepo = productRepo;
        this.billRepo = billRepo;
    }

    // Lookup Product by Scanned Barcode
    @GetMapping("/products/{barcode}")
    public ResponseEntity<Product> getProductByBarcode(@PathVariable String barcode) {
        return productRepo.findByBarcode(barcode)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    // List All Products
    @GetMapping("/products")
    public List<Product> getAllProducts() {
        return productRepo.findAll();
    }

    // Add New Product to Catalog
    @PostMapping("/products")
    public Product createProduct(@RequestBody Product product) {
        return productRepo.save(product);
    }

    // Save Completed Bill & Line Items
    @PostMapping("/bills")
    public Bill saveBill(@RequestBody Bill bill) {
        if (bill.getInvoiceNo() == null) {
            bill.setInvoiceNo("INV-" + (100000 + new Random().nextInt(900000)));
        }
        return billRepo.save(bill);
    }

    // Retrieve Bill History & Sales Summary
    @GetMapping("/bills")
    public List<Bill> getBillHistory() {
        return billRepo.findAllByOrderByCreatedAtDesc();
    }
}
